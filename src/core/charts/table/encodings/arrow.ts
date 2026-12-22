import { readerFloorPx } from '../../../typeFloors';
import { isFigureColumn } from '../chips';
import { DEFAULT_TARGET } from '../../../target';
import type { RenderTarget } from '../../../types/options';
import type { FontSpec } from '../../../text';
import type { SceneNode } from '../../../types/scene';
import type { ArrowScale, EncodingContext, ResolvedColumn, ResolvedRow } from '../../../types/table';
import { maxOf } from '../../../arrays';
import { chartString } from '../../../strings/table';

interface ArrowMetrics {
  scale: ArrowScale;
  target?: RenderTarget;
  textScale?: number;
  font: FontSpec;
  maxAbs: number;
  valueX: number;
}

const ARROW_GAP = 4;

/** The scale of a figure column that draws arrows, supplied or computed; undefined elsewhere. Both surfaces ask this. */
export const arrowScale = (column: ResolvedColumn): ArrowScale | undefined =>
  column.cellEncoding?.type === 'arrow' && isFigureColumn(column) ? column.cellEncoding.scale : undefined;

/** The number a cell prints: its raw figure, negated where its row carries sign -1. */
export const printedNumber = (cell: { raw: unknown; negated?: true }): number => (cell.negated ? -(cell.raw as number) : (cell.raw as number));

/**
 * 'absolute' cuts the change itself (a percent column's points) at 10 and 2,
 * so the glyph says what the key says; 'relative' cuts its share of the
 * column's largest change at the same steps.
 */
export function arrowGlyph(value: number, maxAbs: number, scale: ArrowScale): string {
  const share = scale === 'absolute' ? value / 100 : maxAbs > 0 ? value / maxAbs : 0;
  if (share > 0.1) return '↑';
  if (share > 0.02) return '↗';
  if (share >= -0.02) return '→';
  if (share >= -0.1) return '↘';
  return '↓';
}

/** The arrow shapes in the order they rise, with what each means under each cut. */
const ARROW_KEY = [
  ['↑', 'tableArrowRise10'],
  ['↗', 'tableArrowRise2'],
  ['→', 'tableArrowFlat'],
  ['↘', 'tableArrowFall2'],
  ['↓', 'tableArrowFall10'],
] as const;

export interface ArrowKeyEntry {
  id: string;
  label: string;
  glyph: string;
}

/**
 * The key of the arrow shapes a table draws, each shape once,
 * in the order they rise. Both surfaces draw these entries.
 */
export function arrowKey(columns: readonly ResolvedColumn[], rows: readonly ResolvedRow[], language?: string): ArrowKeyEntry[] {
  const drawn = { absolute: new Set<string>(), relative: new Set<string>() };
  for (const column of columns) {
    const scale = arrowScale(column);
    if (scale === undefined) continue;
    const values = rows.flatMap((row) => {
      const cell = row.cells[column.id];
      return cell?.state === 'value' && typeof cell.raw === 'number' ? [printedNumber(cell)] : [];
    });
    const maxAbs = Math.max(0, maxOf(values.map(Math.abs)));
    for (const value of values) drawn[scale].add(arrowGlyph(value, maxAbs, scale));
  }
  // A table with both cuts keys each: the plain shapes first, then the shares of the largest change.
  return (['absolute', 'relative'] as const).flatMap((scale) => ARROW_KEY.filter(([glyph]) => drawn[scale].has(glyph))
    .map(([glyph, key]) => ({ id: scale === 'absolute' ? `arrowKey:${glyph}` : `arrowKey:relative:${glyph}`, label: chartString({ locale: { language } }, scale === 'absolute' ? key : `${key}Relative`), glyph })));
}

export function emitArrow(context: EncodingContext, metrics: ArrowMetrics): SceneNode[] {
  if (context.cell.state !== 'value' || typeof context.cell.raw !== 'number') return [];
  const value = printedNumber(context.cell);

  const glyph = arrowGlyph(value, metrics.maxAbs, metrics.scale);
  let font = metrics.font;
  let glyphWidth = context.measure(glyph, font).width;
  const valueWidth = context.measure(context.cell.displayed, metrics.font).width;
  const valueLeft = metrics.valueX - valueWidth;
  const available = valueLeft - context.box.x - ARROW_GAP;
  if (available <= 0) return [];
  if (glyphWidth > available) {
    const floor = Math.min(font.size, readerFloorPx(metrics.target ?? DEFAULT_TARGET, 'label', metrics.textScale));
    font = { ...font, size: Math.max(floor, (font.size * available) / glyphWidth) };
    glyphWidth = context.measure(glyph, font).width;
    if (glyphWidth > available) return [];
  }

  return [
    {
      t: 'text', typeRole: 'label',
      id: context.nodeId('arrow'),
      x: valueLeft - ARROW_GAP - glyphWidth,
      y: context.box.y + (context.box.h - context.measure(glyph, font).height) / 2,
      lines: [glyph],
      align: 'start',
      font,
      // The glyph prints in its figure's text colour, as the grid's arrow inherits it.
      ink: context.toneInk ?? { token: 'neutral' },
      owner: context.owner,
      part: 'tableArrow',
    },
  ];
}
