import { validateScene } from '../core/svg/sceneValidation';
import { sceneHatches, rectPaint, textPlacement, type HatchFills } from '../core/svg/sceneDrawing';
import { plainText } from '../core/inlineBold';
import { ENGINE_REV } from '../core/engine';
import { NormalizeError } from '../core/normalize/shared';
/**
 * React fold over a Geometry scene. Renders exactly what the
 * layout computed — no measuring, no repositioning, no chart knowledge.
 */

import { Fragment, useContext, type CSSProperties, type KeyboardEvent, type ReactElement } from 'react';
import { POINTER_TRANSPARENT_PARTS } from '../core/svgPath';
import type { ScenePaint } from './scenePaint';
import { resolvePaint } from '../core/svg/paint';
import { BoardplotThemeContext } from './themeContext';
import { useScopedId } from './idPrefix';
import { strokeToken } from '../core/theme';
import { haloPaint } from '../core/haloPaint';
import { numericVariant, textRole } from '../core/textRole';
import { sceneAttributes } from './sceneAttributes';
import type { Id } from '../core/types/cell';
import type { Paint, SceneNode } from '../core/types/scene';
import type { RenderGeometry } from './prepared';
import type { Theme } from '../core/types/theme';

interface SceneRendererProps {
  geometry: RenderGeometry;
  theme: Theme;
  /** Shrink to the parent width, or keep intrinsic size. */
  responsive?: boolean;
  /** Leave out the canvas rectangle when transparent. */
  background?: 'theme' | 'transparent';
  style?: CSSProperties;
  onElementClick?: (node: SceneNode) => void;
  /** Called with the series id when the reader clicks a series' line or area, its name label or its legend entry. */
  onSeriesClick?: (seriesId: Id) => void;
  /** Makes the keyboard stops of the scene (an event's marker or title line) focusable: set while hover opens a card on focus. */
  focusStops?: boolean;
}

/** Marks that answer a series click. Name labels and legend labels are also keyboard buttons; the rest are pointer-only, so one series adds no tab stop per point. */
const SERIES_POINTER_PARTS: ReadonlySet<string> = new Set(['line', 'lineCasing', 'area', 'marker', 'labelSwatch', 'swatch']);
const SERIES_KEY_PARTS: ReadonlySet<string> = new Set(['series', 'legendLabel']);

/** Inherited host text properties the layout did not measure with. */
const TEXT_RESETS: CSSProperties = {
  textTransform: 'none', letterSpacing: 'normal', wordSpacing: 'normal', fontStyle: 'normal', fontVariant: 'normal',
};

function invalidGeometry(detail: string): never {
  throw new NormalizeError('invalid-geometry', '', `invalid React geometry ${detail}`,
    'Check the options and the data for a value that is not a finite number, such as an axis bound or a size written as text.');
}

export function SceneRenderer({
  geometry,
  theme,
  responsive = true,
  background: canvasBackground,
  style,
  onElementClick,
  onSeriesClick,
  focusStops,
}: SceneRendererProps): ReactElement {
  const provider = useContext(BoardplotThemeContext);
  const patternScope = useScopedId();
  validateScene(geometry, invalidGeometry);
  const { size, presentation } = geometry;
  const natural = presentation?.naturalSize;
  const width = natural?.unit === 'pt' ? `${natural.width}pt` : size.width;
  const height = natural?.unit === 'pt' ? `${natural.height}pt` : size.height;
  const legendItems = new Map(geometry.legend?.items.flatMap(item => [[item.swatchNodeId, item.id], [item.labelId, item.id]] as [string, string][]) ?? []);
  const { paint, background, style: variables } = provider?.scenePaint(geometry, theme) ?? { paint: (source: Paint) => resolvePaint(source, theme), background: theme.color.background, style: {} };

  const { patterns, fills } = sceneHatches(geometry.scene, () => ({ theme, paint }), id => `${patternScope}-${id}`);
  return (
    <svg
      viewBox={`0 0 ${size.width} ${size.height}`}
      preserveAspectRatio="xMidYMid meet"
      role="img"
      data-bp-engine={ENGINE_REV}
      data-bp-chart={geometry.type}
      data-bp-instance={patternScope}
      data-bp-card={geometry.type === 'kpi' || geometry.type === 'bullet' ? geometry.type : undefined}
      data-bp-sizing={geometry.sizing ? JSON.stringify(geometry.sizing) : undefined}
      data-bp-mode={geometry.mode}
      aria-label={plainText(geometry.a11y.title)}
      aria-describedby={`${patternScope}-desc`}
      width={width}
      height={height}
      direction="ltr"
      style={{ ...responsive && { maxWidth: '100%', height: 'auto' }, display: 'block', ...TEXT_RESETS, ...variables, ...style }}
      fontFamily={theme.type.family}
    >
      {geometry.a11y.includeTitle === true && <title>{plainText(geometry.a11y.title)}</title>}
      <desc id={`${patternScope}-desc`}>{plainText(geometry.a11y.desc)}</desc>
      {patterns.size > 0 && <defs>
        {[...patterns.values()].map(({ id, size, background, d, stroke, strokeWidth }) =>
          <pattern key={id} id={id} patternUnits="userSpaceOnUse" width={size} height={size}>
            <rect width={size} height={size} fill={background} />
            <path d={d} fill="none" stroke={stroke} strokeWidth={strokeWidth} />
          </pattern>)}
      </defs>}
      {canvasBackground !== 'transparent' && <rect x={0} y={0} width={size.width} height={size.height} fill={background} />}
      {geometry.scene.map((node) => {
        const drawn = <Node key={node.id} node={node} theme={theme} paint={paint} fills={fills} onClick={onElementClick} onSeriesClick={onSeriesClick} legendItem={legendItems.get(node.id)} focusStops={focusStops} />;
        return node.tx || node.ty ? <g key={node.id} transform={`translate(${node.tx ?? 0},${node.ty ?? 0})`}>{drawn}</g> : drawn;
      })}
    </svg>
  );
}

function Node({
  node,
  theme,
  fills,
  paint,
  onClick,
  onSeriesClick,
  legendItem,
  focusStops,
}: {
  node: SceneNode;
  theme: Theme;
  fills: HatchFills | undefined;
  paint: ScenePaint;
  onClick?: (node: SceneNode) => void;
  onSeriesClick?: (seriesId: Id) => void;
  legendItem?: string;
  focusStops?: boolean;
}): ReactElement | null {
  const common = { ...sceneAttributes(node, legendItem), ...nodeInteraction(node, onClick, onSeriesClick, focusStops),
    ...(POINTER_TRANSPARENT_PARTS.has(node.part) ? { pointerEvents: 'none' as const } : {}) };

  switch (node.t) {
    case 'image':
      return <image {...common} x={node.rect.x} y={node.rect.y} width={node.rect.w} height={node.rect.h}
        href={node.src} preserveAspectRatio="xMidYMid meet" role="img" aria-label={node.alt}><title>{node.alt}</title></image>;
    case 'rect': {
      const { rect } = node;
      const { fill, stroke, strokeWidth } = rectPaint(node, theme, paint, fills);
      return (
        <rect
          {...common}
          x={rect.x}
          y={rect.y}
          width={rect.w}
          height={rect.h}
          rx={node.radius}
          fill={fill}
          stroke={stroke}
          strokeWidth={strokeWidth}
          {...(node.title !== undefined && common.role === undefined ? { role: 'img', 'aria-label': node.title } : {})}
        >{node.title !== undefined && <title>{node.title}</title>}</rect>
      );
    }
    case 'line':
      return (
        <line
          {...common}
          x1={node.x1}
          y1={node.y1}
          x2={node.x2}
          y2={node.y2}
          stroke={paint(node.stroke)}
          strokeWidth={node.width}
          strokeDasharray={node.dash?.join(' ')}
          strokeLinecap={node.lineCap}
        />
      );
    case 'path':
      return (
        <path
          {...common}
          d={node.d}
          fill={fills?.get(node) ?? (node.fill ? paint(node.fill) : 'none')}
          stroke={node.stroke ? paint(node.stroke) : undefined}
          strokeWidth={node.stroke ? (node.width ?? strokeToken(theme, 'rule')) : undefined}
          strokeDasharray={node.dash?.join(' ')}
          strokeLinecap={node.lineCap}
          strokeLinejoin="round"
        />
      );
    case 'circle':
      return (
        <circle
          {...common}
          cx={node.cx}
          cy={node.cy}
          r={node.r}
          fill={paint(node.fill)}
          stroke={node.stroke ? paint(node.stroke) : undefined}
          // A ring carries its own weight. Without this the
          // sparkline's last-point ring drew at SVG's own 1 px default here
          // while the serialized SVG drew the 1.5 the spec asks for.
          strokeWidth={node.stroke ? (node.strokeWidth ?? strokeToken(theme, 'mark')) : undefined}
        >{node.title !== undefined && <title>{node.title}</title>}</circle>
      );
    case 'text': {
      const { x, baselineY, lineH, letterSpacing } = textPlacement(node);
      // Same shape as the SVG serializer: the <text> element itself
      // carries data-id, data-part and data-bp-role, the backing is a sibling
      // that fades with the label and still takes the label's click.
      const role = textRole(node);
      const figures = numericVariant(role, theme);
      const placed = {
        x,
        y: baselineY,
        transform: node.rotate ? `rotate(${node.rotate} ${x} ${baselineY})` : undefined,
        textAnchor: node.align === 'middle' ? 'middle' : node.align === 'end' ? 'end' : 'start',
        fontFamily: node.font.family !== theme.type.family ? node.font.family : undefined,
        fontSize: node.font.size,
        fontWeight: node.font.weight,
        ...(node.font.style === undefined ? {} : { fontStyle: node.font.style }),
        letterSpacing: letterSpacing || undefined,
      } as const;
      const style = figures ? { fontVariantNumeric: figures } : undefined;
      // Styled runs: no per-tspan x — the font engine owns the intra-line advance (see SceneNode.runs).
      const runSpans = (runs: readonly { text: string; weight?: number }[]) => runs.map((run, j) => (
        <tspan key={j} fontWeight={run.weight !== undefined && run.weight !== node.font.weight ? run.weight : undefined}>{run.text}</tspan>
      ));
      const spans = node.runs
        ? runSpans(node.runs)
        : node.lines.map((line, i) => (
            <Fragment key={i}>
              {/* A separate space keeps the words of two lines apart in the text a reader copies or reads out, as in the SVG serializer. */}
              {i === 0 || /\S-$/.test(node.lines[i - 1]!) ? null : <tspan x={x} dy={0}>{' '}</tspan>}
              <tspan x={x} dy={i === 0 ? 0 : lineH}>
                {node.lineRuns ? runSpans(node.lineRuns[i]!) : line}
              </tspan>
            </Fragment>
          ));
      // The halo is a stroked copy under the label, as in the SVG serializer
      //: paint-order on one element is lost in Office and LibreOffice.
      const halo = node.halo ? paint(haloPaint(node.ink, theme)) : undefined;
      return (
        <>
          {node.backing && (
            <rect
              x={node.backing.x}
              y={node.backing.y}
              width={node.backing.w}
              height={node.backing.h}
              fill={paint({ token: 'background' })}
              opacity={node.opacity === undefined ? 0.92 : 0.92 * node.opacity}
              onClick={common.onClick}
            />
          )}
          {halo && (
            <text aria-hidden="true" opacity={node.opacity} onClick={common.onClick} {...placed}
              fill={halo} stroke={halo} strokeWidth={2.5} strokeLinejoin="round" style={style}>
              {spans}
            </text>
          )}
          <text {...common} data-bp-role={role} {...placed} fill={paint(node.ink)} style={style}>
            {node.title && <title>{node.title}</title>}
            {spans}
          </text>
        </>
      );
    }
    default:
      return null;
  }
}

function nodeInteraction(node: SceneNode, onElementClick?: (node: SceneNode) => void, onSeriesClick?: (seriesId: Id) => void, focusStops?: boolean) {
  const seriesId = node.owner.seriesId;
  const seriesPart = !onElementClick && onSeriesClick !== undefined && seriesId !== undefined
    && (SERIES_POINTER_PARTS.has(node.part) || SERIES_KEY_PARTS.has(node.part));
  const onClick = onElementClick ? () => onElementClick(node) : seriesPart ? () => onSeriesClick(seriesId) : undefined;
  // A series click on a line, area, marker or swatch is pointer-only: one series adds no tab stop per point.
  const keyboard = onClick !== undefined && !(seriesPart && SERIES_POINTER_PARTS.has(node.part));
  // An event's marker or title line: a stop that opens the event's hover card on focus. It is named by its full reading.
  const stop = focusStops === true && !keyboard && (node.t === 'circle' || node.t === 'text') && node.focusStop === true;
  return {
    opacity: node.opacity,
    'data-id': node.id,
    'data-part': node.part,
    ...(onClick && !keyboard ? { style: { cursor: 'pointer' } } : {}),
    onClick,
    onKeyDown: keyboard
      ? (event: KeyboardEvent<SVGElement>) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          onClick();
        }
      : undefined,
    ...(stop ? { 'data-bp-stop': '' } : {}),
    tabIndex: keyboard || stop ? 0 : undefined,
    role: keyboard ? 'button' : stop ? 'img' : undefined,
    'aria-label': stop && (node.t === 'circle' || node.t === 'text') ? node.title : keyboard ? (seriesPart ? (node.t === 'text' ? node.lines.join(' ') : seriesId) : [node.part, node.display?.value].filter(Boolean).join(': ') || node.id) : undefined,
  };
}
