/** Likert comparisons use response shares, independently of their drawing direction. */
import { marginBracketLayout } from '../../annotateLinks';
import { maxOf } from '../../arrays';
import { unionRect } from '../../geometry';
import { TOTAL_PART } from '../../label/solver';
import type { PlacedLabel } from '../../types/scene';
import { differenceExample } from '../../formatSpec';
import type { BarAnnotationPass } from '../bar/layout';
import type { Furnished, LikertData, LikertDerived } from './layout';

/** Gap between the plot's right edge and the brackets. */
export const BRACKET_CLEAR = 8;

/** The brackets by plot height, since a layout also tries heights it does not keep: `need().right` is how far they reached right of their start. */
export type BracketHolder = Map<number, { need: () => { right: number } }>;

/**
 * A CAGR or difference sits as a bracket in the room right of
 * the plot, from the middle of one row to the other, and names the response
 * option and the period it measures. `holder` gets the brackets, so the
 * likert can read how far they went, reserve that room and lay out again.
 * `furnish` seats the net and base columns and the stacked statements, which
 * the likert draws after the bars, so a callout keeps clear of them.
 */
export function likertAnnotationPass(
  data: LikertData, shares: LikertDerived['shares'], net: LikertDerived['net'], format = '0%', holder?: BracketHolder, furnish?: (on: Furnished) => void,
): BarAnnotationPass {
  return (input, marks) => {
    // On a narrow plot the nets reach past its edge: the brackets start right of them.
    const netEdge = input.occupied.hitsWhich({ x: 0, y: input.plot.y, w: Infinity, h: input.plot.h }).map(({ part, rect }) => (part === TOTAL_PART ? rect.x + rect.w : 0));
    const brackets = marginBracketLayout(input.theme, { right: maxOf([input.plot.x + input.plot.w, ...netEdge]) + BRACKET_CLEAR }, { wrapLead: true });
    holder?.set(input.plot.h, brackets);
    if (furnish && input.annotations.length > 0) {
      const { occupied } = input;
      const claims = occupied.hitsWhich({ x: 0, y: 0, w: Infinity, h: Infinity });
      const nets = claims.filter((claim) => claim.part === TOTAL_PART);
      const key = claims.find((claim) => claim.kind === 'legend');
      const labels = nets.map(({ rect, owner }) => ({ kind: 'grandTotal', rect, owner }) as PlacedLabel);
      for (const claim of nets) occupied.release?.(claim);
      furnish({ labels, scene: [], marks, plot: input.plot, ...(key ? { legend: { rect: key.rect, items: [] } } : {}) });
      for (const label of labels) occupied.claim(label.rect, 'label', label.owner);
    }
    return { ...input, format, calloutLeaderClear: 'preferred', differenceFormat: differenceExample(format),
      comparisonLayout: brackets,
      resolve(ref) {
        const norm = typeof ref === 'string' ? { categoryId: ref } : ref;
        if (!('categoryId' in norm)) return null;
        const item = data.items.find(i => i.id === norm.categoryId);
        if (!item) return null;
        const bars = marks.rows.find(r => r.id === item.id)?.bars ?? [];
        const rowRect = bars.length ? bars.map(b => b.rect).reduce((a, b) => unionRect(a, b)) : undefined;
        const period = { date: item.date, label: item.label ?? item.id, ...(rowRect ? { row: { y: rowRect.y, h: rowRect.h } } : {}) };
        if (!norm.seriesId) {
          const anchor = input.resolve(ref);
          return anchor ? { ...anchor, ...period, value: norm.edge === 'start' ? 0 : net[item.id]! } : null;
        }
        const option = data.scale.find(s => [s.id, `likert:${s.id}`, `likert:${s.id}:neg`, `likert:${s.id}:pos`].includes(norm.seriesId!));
        if (!option) return null;
        const anchor = input.resolve(ref)
          ?? input.resolve({ ...norm, seriesId: `likert:${option.id}` })
          ?? input.resolve({ ...norm, seriesId: `likert:${option.id}:pos` })
          ?? input.resolve({ ...norm, seriesId: `likert:${option.id}:neg` });
        const own = bars.filter(b => [`likert:${option.id}`, `likert:${option.id}:neg`, `likert:${option.id}:pos`].includes(b.seriesId)).map(b => b.rect);
        if (!anchor || own.length === 0) return null;
        const segment = own.reduce(unionRect);
        // Where a leader beside the row would run through the other shares, the callout stands over its segment.
        return { ...anchor, ...period, calloutOver: { x: segment.x + segment.w / 2, y: segment.y }, value: shares[item.id]![option.id]!,
          series: { id: option.id, label: option.label ?? option.id },
          owner: { categoryId: item.id, seriesId: option.id } };
      },
    };
  };
}
