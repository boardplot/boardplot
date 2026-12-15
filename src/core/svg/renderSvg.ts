import { svgChecks, validateScene } from './sceneValidation';
import { sceneHatches, rectPaint, textPlacement, type HatchFills } from './sceneDrawing';
import { plainText } from '../inlineBold';
import { ENGINE_REV } from '../engine';
/**
 * Framework-free SVG serializer. React and the CLI are both
 * folds over the same scene; this is the canonical text fold. Deterministic:
 * same geometry + theme ⇒ identical bytes.
 */

import type { Geometry, Paint, SceneNode } from '../types/scene';
import type { Theme } from '../types/theme';
import { POINTER_TRANSPARENT_PARTS } from '../svgPath';
import { strokeToken, resolveTheme } from '../theme';
import { sceneThemeBindings } from '../repaintGeometry';
import { haloPaint } from '../haloPaint';
import { numericVariant, textRole } from '../textRole';
import { assertPaintToken, checkedColor, resolvePaint, validateTint } from './paint';


export interface RenderSvgOptions {
  /** Draw the theme canvas (default) or leave the outer canvas transparent (`false`). */
  background?: boolean;
  /** Emit progressive-enhancement metadata without changing chart geometry. */
  interactive?: boolean;
  /** Claim records for this chart; only records with matching nodeIds are marked. */
  claims?: readonly { id: string; nodeId?: string }[];
  /**
   * Suffix that makes every `id` this SVG emits unique inside a HOST document.
   *
   * The ids in the output are the description (`bp-desc`), the optional title
   * and the hatch pattern defs. The patterns are content-addressed so identical
   * patterns dedupe *within* one chart, which is exactly what makes them
   * collide *across* charts: two exhibits with the same forecast hatch emit the
   * same `id="bp-hatch-…"`, and a host page that inlines both holds ONE
   * document. Duplicate ids are invalid HTML and make `url(#…)` ambiguous; a
   * chart hidden in a closed `<details>` then takes the visible chart's hatch
   * with it.
   *
   * Every exporter passes one: the CLI and MCP render the spec's source hash,
   * the React export the same hash of its request. A caller that inlines
   * charts it serializes itself MUST pass a scope unique per placement.
   */
  idScope?: string;
}

/** Scopes are pasted into an id and into `url(#…)`; keep them boring and loud. */
const ID_SCOPE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/**
 * XML 1.0 §2.2 Char is the whole grammar of what a document may contain:
 *   #x9 | #xA | #xD | [#x20-#xD7FF] | [#xE000-#xFFFD] | [#x10000-#x10FFFF]
 * Everything outside it — U+0000..U+0008, U+000B, U+000C, U+000E..U+001F,
 * U+FFFE, U+FFFF, and any unpaired UTF-16 surrogate — has NO representation
 * in XML 1.0. A numeric character reference does not help: `&#0;` is itself
 * ill-formed (§4.1 requires the referenced character to match Char), so there
 * is no escaping our way out. The only honest options are to drop the
 * characters (silent content loss) or to refuse the document. We
 * refuse: this serializer already fails closed on an invalid color, paint
 * token or coordinate, and a chart whose category label is not expressible is
 * exactly as unrenderable as one whose fill is not a color.
 *
 * Returns the index and UTF-16 code unit of the first offending unit.
 */
function xmlCharFault(value: string): { index: number; unit: number } | undefined {
  for (let i = 0; i < value.length; i += 1) {
    const unit = value.charCodeAt(i);
    if (unit >= 0x20 && unit <= 0xd7ff) continue;
    if (unit === 0x09 || unit === 0x0a || unit === 0x0d) continue;
    if (unit >= 0xe000 && unit <= 0xfffd) continue;
    if (unit >= 0xd800 && unit <= 0xdbff) {
      // High surrogate: legal only as the first half of a pair. Reading past
      // the end yields NaN, which fails the range test — a trailing high
      // surrogate is a fault, as it must be.
      const low = value.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        i += 1;
        continue;
      }
    }
    return { index: i, unit };
  }
  return undefined;
}

const codePointName = (unit: number) => `U+${unit.toString(16).toUpperCase().padStart(4, '0')}`;

/** Render a string for an error message with every non-printable unit escaped,
 *  so the message can be logged, diffed and pasted without carrying the fault. */
function printable(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const unit = value.charCodeAt(i);
    out +=
      unit >= 0x20 && unit <= 0x7e
        ? value[i]
        : `\\u${unit.toString(16).toUpperCase().padStart(4, '0')}`;
  }
  return out;
}

/** Distinguishable so callers can add the node context they own without
 *  re-wording the serializer's other fail-closed errors. */
export class XmlCharError extends Error {}

function assertXmlText(value: string, channel: string): string {
  const fault = xmlCharFault(value);
  if (!fault) return value;
  const kind =
    fault.unit >= 0xd800 && fault.unit <= 0xdfff
      ? 'unpaired surrogate'
      : fault.unit === 0xfffe || fault.unit === 0xffff
        ? 'non-character'
        : 'control character';
  throw new XmlCharError(
    `invalid XML character ${codePointName(fault.unit)} (${kind}) at index ${fault.index} ` +
      `of ${channel} '${printable(value)}': XML 1.0 cannot represent it, ` +
      `not even as a character reference — remove it from the source string`,
  );
}

/**
 * Every user-facing string crosses into the document through here, so the
 * well-formedness check lives here too: no channel can be added without it.
 *
 * TAB/LF/CR are legal Char but are collapsed to spaces by attribute-value
 * normalization (§3.3.3). Since one `esc` serves both attributes and text
 * content, they are emitted as character references: identical meaning in
 * content, and the only way an attribute keeps them.
 */
const ESCAPABLE = /[&<>"\t\n\r]/;
const esc = (s: string, channel = 'text') => {
  // Most channels (numbers, ids, colors) carry none of the seven escapable
  // characters; one combined test skips the replace chain for them. The
  // fault scan still runs on every path, so refusals are unchanged.
  if (!ESCAPABLE.test(s)) return assertXmlText(s, channel);
  return assertXmlText(s, channel)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\t/g, '&#9;')
    .replace(/\n/g, '&#10;')
    .replace(/\r/g, '&#13;');
};

function colorAttr(value: string): string {
  const color = checkedColor(value);
  return esc(color);
}

/**
 * A fill attribute. A #rrggbbaa or #rgba colour becomes a plain colour plus
 * fill-opacity, because LibreOffice paints an 8-digit hex fill opaque black.
 */
function fillAttr(fill: string): string {
  const m = /^#(?:([0-9a-f]{6})([0-9a-f]{2})|([0-9a-f]{3})([0-9a-f]))$/i.exec(fill);
  if (!m) return `fill="${fill}"`;
  const rgb = m[1] ?? m[3]!;
  const alpha = parseInt(m[2] ?? m[4]!.repeat(2), 16);
  return alpha === 255 ? `fill="#${rgb}"` : `fill="#${rgb}" fill-opacity="${Number((alpha / 255).toFixed(3))}"`;
}

function validateNumber(
  label: string,
  value: number | undefined,
  minimum?: number,
): void {
  if (
    value !== undefined &&
    (!Number.isFinite(value) || (minimum !== undefined && value < minimum))
  ) {
    throw new Error(`invalid SVG numeric ${label} '${String(value)}'`);
  }
}

function validateThemeNumbers(theme: Theme): void {
  validateNumber('theme.pattern.hatchGap', theme.pattern.hatchGap, Number.MIN_VALUE);
  validateNumber('theme.pattern.hatchStrokeWidth', theme.pattern.hatchStrokeWidth, 0);
  validateNumber('theme.pattern.hatchAngle', theme.pattern.hatchAngle);
  validateNumber('theme.pattern.outlineStrokeWidth', theme.pattern.outlineStrokeWidth, 0);
}

function validateThemeColors(theme: Theme): void {
  const color = theme.color;
  const values = [
    color.good,
    color.bad,
    color.warn,
    color.neutral,
    color.neutralLight,
    color.highlight,
    color.focus,
    color.spark,
    color.neutralMark,
    color.goodFill,
    color.badFill,
    color.warnFill,
    color.inkMeta,
    color.rest,
    color.othersMark,
    color.markInk,
    color.heatTop,
    color.heatTopInk,
    color.cohortLow,
    color.cohortMid,
    color.cohortHigh,
    color.onFillInk,
    color.onFillLightInk,
    color.rule,
    color.reference,
    color.total,
    color.others,
    color.ink,
    color.inkInverse,
    color.inkMuted,
    color.axis,
    color.grid,
    color.leader,
    color.background,
    ...color.series,
    ...(color.casePair ?? []),
    ...(color.stack ?? []),
    ...Object.values(color.palettes ?? {}).flat(),
    ...Object.values(color.status),
    color.colorblind.good,
    color.colorblind.bad,
  ];
  for (const value of values) {
    if (value !== undefined) checkedColor(value);
  }
}

interface PaintFormatter {
  attr: (paint: Paint) => string;
  background: () => string;
  halo: (ink: Paint) => string;
}

function paintFormatter(theme: Theme): PaintFormatter {
  const attr = (paint: Paint): string => {
    if ('css' in paint) return colorAttr(paint.css);
    if ('token' in paint) assertPaintToken(paint.token);
    validateTint(paint.tint);
    return colorAttr(resolvePaint(paint, theme));
  };
  return {
    attr,
    background: () => attr({ token: 'background' }),
    halo: (ink) => attr(haloPaint(ink, theme)),
  };
}

export { TEXT_ASCENT } from '../text';

const n2 = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(2));

const XLINK_NS = 'http://www.w3.org/1999/xlink';

/**
 * The root's own size, capped to its container, and resets for the inherited
 * text properties a host page can set: the layout measured every label
 * without them, so an inherited uppercase or letter-spacing overflows it.
 * `direction` is an attribute beside it.
 */
const ROOT_STYLE =
  'max-width:100%;height:auto;text-transform:none;letter-spacing:normal;word-spacing:normal;font-style:normal;font-variant:normal';

interface InteractiveContext {
  categoryLabels: Map<string, string>;
  seriesLabels: Map<string, string>;
  legendKeysByNodeId: Map<string, string>;
  legendTriggerNodeIds: Set<string>;
  legendKeysByPaint: Map<string, string>;
  claimsByNodeId: Map<string, string>;
}

function fillKey(node: SceneNode | undefined): string | undefined {
  if (!node || !('fill' in node) || !node.fill) return undefined;
  return `${JSON.stringify(node.fill)}\u001f${node.t === 'rect' || node.t === 'path' ? (node.pattern ?? '') : ''}`;
}

function interactiveContext(
  geometry: Geometry,
  claims: RenderSvgOptions['claims'],
): InteractiveContext {
  const categoryLabels = new Map<string, string>();

  for (const label of geometry.labels) {
    if (
      (label.kind === 'category' || label.kind === 'activity') &&
      label.owner.categoryId
    ) {
      categoryLabels.set(label.owner.categoryId, label.text);
    }
  }

  const sceneById = new Map(geometry.scene.map((node) => [node.id, node]));
  const legendKeysByNodeId = new Map<string, string>();
  const legendTriggerNodeIds = new Set<string>();
  const legendKeysByPaint = new Map<string, string>();
  const ambiguousLegendPaints = new Set<string>();
  const seriesLabels = new Map<string, string>();
  for (const item of geometry.legend?.items ?? []) {
    legendKeysByNodeId.set(item.swatchNodeId, item.id);
    legendKeysByNodeId.set(item.labelId, item.id);
    legendTriggerNodeIds.add(item.labelId);
    const swatchKey = fillKey(sceneById.get(item.swatchNodeId));
    if (swatchKey) {
      const existing = legendKeysByPaint.get(swatchKey);
      if (existing && existing !== item.id) {
        legendKeysByPaint.delete(swatchKey);
        ambiguousLegendPaints.add(swatchKey);
      } else if (!ambiguousLegendPaints.has(swatchKey)) {
        legendKeysByPaint.set(swatchKey, item.id);
      }
    }
    const labelNode = sceneById.get(item.labelId);
    if (labelNode?.t === 'text') seriesLabels.set(item.id, labelNode.lines.join(' '));
  }
  for (const label of geometry.labels) {
    if (
      label.kind === 'series' &&
      label.owner.seriesId &&
      !label.owner.categoryId &&
      !seriesLabels.has(label.owner.seriesId)
    ) {
      seriesLabels.set(label.owner.seriesId, label.text);
    }
  }

  const claimsByNodeId = new Map<string, string>();
  for (const claim of claims ?? []) {
    if (claim.nodeId) claimsByNodeId.set(claim.nodeId, claim.id);
  }

  return {
    categoryLabels,
    seriesLabels,
    legendKeysByNodeId,
    legendTriggerNodeIds,
    legendKeysByPaint,
    claimsByNodeId,
  };
}

function renderSvgInternal(
  geometry: Geometry,
  theme: Theme,
  opts: RenderSvgOptions,
): string {
  validateThemeColors(theme);
  validateThemeNumbers(theme);
  validateScene(geometry, detail => { throw new Error(`invalid SVG ${detail}`); }, svgChecks);
  const formatter = paintFormatter(theme);
  // The CLI export paints explicit panel themes as their layouts do.
  const bindings = sceneThemeBindings(geometry).map(binding => {
    const childTheme = resolveTheme(binding.theme);
    return { prefix: binding.prefix, theme: childTheme, formatter: paintFormatter(childTheme) };
  });
  const contextFor = (node: SceneNode) => {
    let context = { theme, formatter };
    for (const binding of bindings) if (node.id.startsWith(binding.prefix)) context = binding;
    return context;
  };
  const interactive = opts.interactive === true;
  const interaction = interactive ? interactiveContext(geometry, opts.claims) : undefined;
  const idScope = opts.idScope;
  if (idScope !== undefined && !ID_SCOPE_PATTERN.test(idScope)) {
    // Fail loud rather than sanitize: sanitizing could fold two distinct
    // scopes onto one string and reintroduce the collision it exists to stop.
    throw new Error(
      `renderSvg: idScope '${idScope}' must match ${ID_SCOPE_PATTERN.source} (it is pasted into an id)`,
    );
  }
  const { size } = geometry;
  // Slide and print declare their natural size in pt from the resolved
  // metadata; screen targets keep px. The viewBox stays in layout px.
  const natural = geometry.presentation?.naturalSize;
  const dims = natural?.unit === 'pt'
    ? `width="${n2(natural.width)}pt" height="${n2(natural.height)}pt"`
    : `width="${n2(size.width)}" height="${n2(size.height)}"`;
  const out: string[] = [];

  // Every inline chart references its own scoped description.
  const titleId = scopedId('bp-title', idScope);
  const descId = scopedId('bp-desc', idScope);
  // xlink:href beside href for importers that only read SVG 1.1.
  const xlink = geometry.scene.some((node) => node.t === 'image') ? ` xmlns:xlink="${XLINK_NS}"` : '';
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg"${xlink} data-bp-engine="${ENGINE_REV}" viewBox="0 0 ${n2(size.width)} ${n2(size.height)}" ` +
      `${dims} direction="ltr" style="${ROOT_STYLE}" ` +
      `preserveAspectRatio="xMidYMid meet" role="${interactive ? 'graphics-document document' : 'img'}" aria-label="${esc(plainText(geometry.a11y.title), 'a11y.title')}" aria-describedby="${descId}" ` +
      `${geometry.sizing ? `data-bp-sizing="${esc(JSON.stringify(geometry.sizing), 'sizing')}" ` : ''}` +
      `${geometry.mode ? `data-bp-mode="${geometry.mode}" ` : ''}` +
      `font-family="${esc(theme.type.family, 'theme.type.family')}"${interactive ? ` data-bp-interactive="" data-bp-chart="${esc(geometry.type, 'geometry.type')}"` : ''}>`,
  );
  if (geometry.a11y.includeTitle === true) {
    out.push(`<title id="${titleId}">${esc(plainText(geometry.a11y.title), 'a11y.title')}</title>`);
  }
  out.push(`<desc id="${descId}">${esc(plainText(geometry.a11y.desc), 'a11y.desc')}</desc>`);

  const { patterns, fills } = sceneHatches(geometry.scene, node => {
    const { theme, formatter } = contextFor(node);
    return { theme, paint: formatter.attr };
  }, id => scopedId(id, idScope));
  if (patterns.size) {
    const defs = [...patterns.values()].map(({ id, size, background, d, stroke, strokeWidth }) =>
      `<pattern id="${esc(id, 'pattern id')}" patternUnits="userSpaceOnUse" width="${size}" height="${size}">` +
      `<rect width="${size}" height="${size}" fill="${background}"/>` +
      `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}"/></pattern>`);
    out.push(`<defs>${defs.join('')}</defs>`);
  }

  if (opts.background !== false) {
    out.push(
      `<rect x="0" y="0" width="${n2(size.width)}" height="${n2(size.height)}" fill="${formatter.background()}"/>`,
    );
  }

  for (const node of geometry.scene) {
    const context = contextFor(node);
    out.push(renderNode(node, context.theme, context.formatter, interaction, fills, theme.type.family));
  }

  out.push('</svg>');
  return out.join('\n');
}

/** Public rendering never rounds data-driven colors. */
export function renderSvg(geometry: Geometry, theme: Theme, opts: RenderSvgOptions = {}): string {
  // A plain-JS caller gets the argument's name, not a TypeError from deep in the paint code.
  if (!theme) throw new TypeError('renderSvg: theme is required; pass the theme the geometry was laid out with, such as request.theme');
  return renderSvgInternal(geometry, theme, opts);
}

/**
 * ONE place where a scope is welded onto an id — the def and the `url(#…)`
 * that points at it must never be derived by two different expressions
 * (a paint decision and its reference must not drift apart).
 */
function scopedId(id: string, scope: string | undefined): string {
  return scope === undefined ? id : `${id}-${scope}`;
}

function renderNode(
  node: SceneNode,
  theme: Theme,
  formatter: PaintFormatter,
  interaction?: InteractiveContext,
  fills?: HatchFills,
  rootFontFamily = theme.type.family,
): string {
  const tf = node.tx || node.ty ? ` transform="translate(${n2(node.tx ?? 0)},${n2(node.ty ?? 0)})"` : '';
  try {
    return renderNodeInner(node, theme, formatter, tf, interaction, fills, rootFontFamily);
  } catch (error) {
    // Name the node that carries the unrepresentable string: without it the
    // author is told a character is bad but not which of 40 labels holds it.
    if (error instanceof XmlCharError) {
      throw new XmlCharError(
        `scene node '${printable(node.id)}' (part '${printable(node.part)}'): ${error.message}`,
      );
    }
    throw error;
  }
}

function interactiveAttrs(node: SceneNode, context: InteractiveContext | undefined): string {
  if (!context) return '';
  const attrs = [` data-bp-part="${esc(node.part, 'node.part')}"`];
  const { owner } = node;
  if (owner.seriesId) {
    attrs.push(` data-bp-series="${esc(owner.seriesId, 'owner.seriesId')}"`);
    const label = context.seriesLabels.get(owner.seriesId);
    if (label) attrs.push(` data-bp-series-label="${esc(label, 'series label')}"`);
  }
  if (owner.categoryId) {
    attrs.push(` data-bp-category="${esc(owner.categoryId, 'owner.categoryId')}"`);
    const label = context.categoryLabels.get(owner.categoryId);
    if (label) attrs.push(` data-bp-category-label="${esc(label, 'category label')}"`);
  }
  if (owner.rowId) attrs.push(` data-bp-row="${esc(owner.rowId, 'owner.rowId')}"`);
  if (owner.colId) attrs.push(` data-bp-column="${esc(owner.colId, 'owner.colId')}"`);

  if (node.display?.value !== undefined) {
    attrs.push(` data-bp-value="${esc(node.display.value, 'display.value')}"`);
  }
  if (node.display?.state !== undefined) {
    attrs.push(` data-bp-state="${esc(node.display.state, 'display.state')}"`);
  }

  const legendKey = context.legendKeysByNodeId.get(node.id);
  const paintKey = context.legendKeysByPaint.get(fillKey(node) ?? '');
  const key =
    legendKey ??
    paintKey ??
    owner.seriesId ??
    owner.segmentId ??
    owner.pointId ??
    owner.categoryId ??
    owner.valueLineId ??
    owner.annotationId ??
    (owner.rowId || owner.colId ? `${owner.rowId ?? ''}:${owner.colId ?? ''}` : undefined);
  if (key) attrs.push(` data-bp-key="${esc(key, 'interaction key')}"`);
  if (context.legendTriggerNodeIds.has(node.id)) attrs.push(' data-bp-legend=""');

  const claim = context.claimsByNodeId.get(node.id);
  if (claim) attrs.push(` data-bp-claim-linked="${esc(claim, 'claim id')}"`);
  if (node.display?.value !== undefined || node.display?.state !== undefined || claim) {
    attrs.push(' data-bp-mark=""');
  }
  return attrs.join('');
}


function renderNodeInner(
  node: SceneNode,
  theme: Theme,
  formatter: PaintFormatter,
  tf: string,
  interaction?: InteractiveContext,
  fills?: HatchFills,
  rootFontFamily = theme.type.family,
): string {
  const rc = interactiveAttrs(node, interaction) + (node.opacity === undefined ? '' : ` opacity="${node.opacity}"`)
    + (POINTER_TRANSPARENT_PARTS.has(node.part) ? ' pointer-events="none"' : '');
  switch (node.t) {
    case 'image': {
      const { rect } = node;
      return `<image${tf} data-id="${esc(node.id)}" data-part="${esc(node.part)}"${rc} x="${n2(rect.x)}" y="${n2(rect.y)}" width="${n2(rect.w)}" height="${n2(rect.h)}" href="${esc(node.src)}" xlink:href="${esc(node.src)}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="${esc(node.alt)}"><title>${esc(node.alt)}</title></image>`;
    }
    case 'rect': {
      const { rect } = node;
      const { fill, stroke, strokeWidth } = rectPaint(node, theme, formatter.attr, fills);
      const extra = stroke === undefined ? '' : ` stroke="${stroke}" stroke-width="${strokeWidth}"`;
      const radius = node.radius ? ` rx="${n2(node.radius)}"` : '';
      const open = `<rect${tf} data-id="${esc(node.id, 'node.id')}" data-part="${esc(node.part, 'node.part')}"${rc} x="${n2(rect.x)}" y="${n2(rect.y)}" width="${n2(rect.w)}" height="${n2(rect.h)}"${radius} ${fillAttr(fill)}${extra}`;
      // A rectangle that stands for text carries it, the way an image does.
      if (node.title === undefined) return `${open}/>`;
      return `${open} role="img" aria-label="${esc(node.title, 'node.title')}"><title>${esc(node.title, 'node.title')}</title></rect>`;
    }
    case 'line': {
      const dash = node.dash ? ` stroke-dasharray="${node.dash.join(' ')}"` : '';
      const lineCap = node.lineCap ? ` stroke-linecap="${esc(node.lineCap, 'line.lineCap')}"` : '';
      return `<line${tf} data-id="${esc(node.id, 'node.id')}" data-part="${esc(node.part, 'node.part')}"${rc} x1="${n2(node.x1)}" y1="${n2(node.y1)}" x2="${n2(node.x2)}" y2="${n2(node.y2)}" stroke="${formatter.attr(node.stroke)}" stroke-width="${node.width}"${dash}${lineCap}/>`;
    }
    case 'path': {
      const fill = fills?.get(node) ?? (node.fill ? formatter.attr(node.fill) : 'none');
      const stroke = node.stroke
        ? ` stroke="${formatter.attr(node.stroke)}" stroke-width="${node.width ?? strokeToken(theme, 'rule')}"`
        : '';
      const dash = node.dash ? ` stroke-dasharray="${node.dash.join(' ')}"` : '';
      const lineCap = node.lineCap ? ` stroke-linecap="${esc(node.lineCap, 'path.lineCap')}"` : '';
      return `<path${tf} data-id="${esc(node.id)}" data-part="${esc(node.part)}"${rc} d="${esc(node.d)}" ${fillAttr(fill)}${stroke}${dash}${lineCap} stroke-linejoin="round"/>`;
    }
    case 'circle': {
      const stroke = node.stroke
        ? ` stroke="${formatter.attr(node.stroke)}" stroke-width="${node.strokeWidth ?? strokeToken(theme, 'mark')}"`
        : '';
      return `<circle${tf} data-id="${esc(node.id, 'node.id')}" data-part="${esc(node.part, 'node.part')}"${rc} cx="${n2(node.cx)}" cy="${n2(node.cy)}" r="${n2(node.r)}" ${fillAttr(formatter.attr(node.fill))}${stroke}${node.title === undefined ? '/>' : `><title>${esc(node.title, 'node.title')}</title></circle>`}`;
    }
    case 'text': {
      const anchor = node.align === 'start' ? 'start' : node.align === 'end' ? 'end' : 'middle';
      const font = node.font;
      const { x: tx0, baselineY, lineH, letterSpacing: ls } = textPlacement(node);
      const ink = formatter.attr(node.ink);
      const backing = node.backing
        ? `<rect x="${n2(node.backing.x)}" y="${n2(node.backing.y)}" width="${n2(node.backing.w)}" height="${n2(node.backing.h)}" fill="${formatter.background()}" opacity="0.92"/>`
        : '';
      const lsAttr = ls ? ` letter-spacing="${n2(ls)}"` : '';
      // Styled runs (single line): tspans WITHOUT x, so the font engine owns
      // the intra-line advance — a per-run x would re-print the width model's
      // error into the joins (see SceneNode.runs).
      const spans = node.runs
        ? node.runs
            .map(
              (run, i) =>
                `<tspan${run.weight !== undefined && run.weight !== font.weight ? ` font-weight="${n2(run.weight)}"` : ''}>${esc(run.text, `text run ${i}`)}</tspan>`,
            )
            .join('')
        : node.lines.map((line, i) => {
            const content = node.lineRuns
              ? node.lineRuns[i]!.map((run, j) =>
                  `<tspan${run.weight !== undefined && run.weight !== font.weight ? ` font-weight="${n2(run.weight)}"` : ''}>${esc(run.text, `text run ${i}.${j}`)}</tspan>`,
                ).join('')
              : esc(line, `text line ${i}`);
            // A separate space keeps extracted words apart without moving anchored text.
            const space = i === 0 || /\S-$/.test(node.lines[i - 1]!) ? '' : `<tspan x="${n2(tx0)}" dy="0"> </tspan>`;
            return `${space}<tspan x="${n2(tx0)}" dy="${i === 0 ? '0' : n2(lineH)}">${content}</tspan>`;
          }).join('');
      // The root <svg> carries the theme family; a node repeats it only when it differs.
      const family =
        font.family && font.family !== rootFontFamily ? ` font-family="${esc(font.family, 'font.family')}"` : '';
      const rotateAttr = node.rotate ? ` transform="rotate(${n2(node.rotate)} ${n2(tx0)} ${n2(baselineY)})"` : '';
      // Figures only on numeric roles; names and prose keep the font default.
      const role = textRole(node);
      const figures = numericVariant(role, theme);
      const numeric = figures ? ` style="font-variant-numeric: ${figures}"` : '';
      const placed = ` x="${n2(tx0)}" y="${n2(baselineY)}" text-anchor="${anchor}"${rotateAttr}${family} font-size="${font.size}" font-weight="${font.weight}"${font.style === undefined ? '' : ` font-style="${font.style}"`}${lsAttr}`;
      // The halo is a copy of the label drawn first, stroked in the halo
      // paint, and the label is drawn over it unstroked. paint-order on one
      // element does the same in browsers, but LibreOffice and the Office
      // importers ignore paint-order and stroke the glyphs away.
      const halo = node.halo ? formatter.halo(node.ink) : '';
      const haloText = halo
        ? `<text aria-hidden="true"${node.opacity === undefined ? '' : ` opacity="${node.opacity}"`}${placed} fill="${halo}" stroke="${halo}" stroke-width="2.5" stroke-linejoin="round"${numeric}>${spans}</text>`
        : '';
      const text = `<text data-id="${esc(node.id, 'node.id')}" data-part="${esc(node.part, 'node.part')}" data-bp-role="${role}"${rc}${placed} fill="${ink}"${numeric}>${spans}</text>`;
      // A cut line keeps its full text as the hover title and accessible name of its group.
      // Inside <text> the title would join the visible words in extracted text.
      if (node.title) {
        const full = esc(node.title, 'node.title');
        return `<g${tf} role="img" aria-label="${full}"><title>${full}</title>${backing}${haloText}${text}</g>`;
      }
      return tf ? `<g${tf}>${backing}${haloText}${text}</g>` : backing + haloText + text;
    }
  }
}
