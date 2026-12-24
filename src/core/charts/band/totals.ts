import type { Rect } from '../../geometry';
import type { SlotCandidate } from '../../label/solver';
import type { TextSize } from './labels';

/** Horizontal stacks keep one right-side reading rail, including all-negative rows. */
export function barTotalCandidates(
  anchor: { x: number; y: number },
  size: TextSize,
): SlotCandidate[] {
  const x = anchor.x + 6;
  const rect: Rect = { x, y: anchor.y - size.height / 2, w: size.width, h: size.height };
  // The total stays at its bar's end, over a connector on a halo; the seat a line higher reads as the next row's, so it comes last.
  return [
    { slot: 'outsideEnd', rect, penalty: 0 },
    { slot: 'outsideEnd', rect, penalty: 1, overConnectors: true },
    {
      slot: 'outsideEndShifted',
      rect: {
        x,
        y: anchor.y - size.height / 2 - size.height - 2,
        w: size.width,
        h: size.height,
      },
      penalty: 4,
    },
  ];
}
