import { memo, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react';
import { cohortWindow } from '../core/charts/cohort/window';
import type { CohortData } from '../core/charts/cohort/types';
import type { Geometry } from '../core/types/scene';
import type { ResolvedChartRequest } from '../core/request';
import { SceneRenderer } from './SceneRenderer';
import { useIsomorphicLayoutEffect } from './useIsomorphicLayoutEffect';

const Frame = memo(SceneRenderer);

export default function CohortWindow({ initial, geometry, request, draw, scroller, background }: {
  initial: string;
  geometry: Geometry;
  request: ResolvedChartRequest;
  draw: (matrix: Geometry) => ReactElement;
  scroller: (element: HTMLDivElement | null) => void;
  background?: 'theme' | 'transparent';
  /** The chart without the window: what shows when this module does not load. */
  plain: ReactElement;
}) {
  const { theme, locale, fontMetrics } = request;
  const { ink, inkMuted, grid, background: paper } = theme.color;
  const plan = useMemo(() => cohortWindow(geometry, theme, fontMetrics, locale?.language), [geometry, theme, fontMetrics, locale]);
  const { frame, matrix, box, periods, names, count, basis, start, joined, pitch, height, head, font } = plan;
  const de = locale?.language?.startsWith('de');
  const unit = (request.data as CohortData).periodLabel || (de ? 'Periode' : 'Period');
  const [picked, pick] = useState(initial);
  const selected = periods.find(p => p.periodId === picked) ?? periods[0]!;
  const t = selected.periodIndex;
  const latest = names.filter(r => r.data && t < r.data.observedPeriods).at(-1);
  const active = latest?.data?.active[t];
  const denominator = basis === 'previous' && t > 0 ? latest?.data?.active[t - 1] : latest?.data?.base;
  const heading = useRef<HTMLButtonElement>(null);
  useIsomorphicLayoutEffect(() => {
    const button = heading.current;
    const track = button?.closest<HTMLElement>('[data-bp-scroll]');
    if (!button || !track) return;
    const left = button.offsetLeft;
    if (left < track.scrollLeft || left + pitch > track.scrollLeft + track.clientWidth) {
      track.scrollLeft = Math.max(0, left + pitch - track.clientWidth);
    }
  }, [selected, pitch]);
  const line: CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', height: head, color: inkMuted };
  const cell: CSSProperties = { boxSizing: 'border-box', padding: '0 3px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'center' };
  const tracks: CSSProperties = { display: 'grid', gridTemplateColumns: joined + 'px ' + start + 'px', lineHeight: height + 'px' };
  return <div style={{ position: 'relative' }} data-bp-cohort-window="">
    <div aria-hidden="true"><Frame geometry={frame} theme={theme} background={background} responsive={false} /></div>
    <div style={{ position: 'absolute', left: box.x, top: box.y, width: box.w, height: box.h, color: ink, fontFamily: font.family,
      fontSize: font.size, fontVariantNumeric: 'tabular-nums', overflow: 'auto' }}>
      <label style={line}>
        {de ? 'Markierte Periode' : unit === 'Month' ? 'Highlighted month' : 'Highlighted period'}
        <select value={selected.periodId} onChange={event => pick(event.currentTarget.value)}
          style={{ font: 'inherit', fontWeight: 500, color: ink, background: paper, border: '1px solid ' + grid, padding: '3px 6px' }}>
          {periods.map(p => <option key={p.periodId} value={p.periodId}>{unit} {p.periodIndex}</option>)}
        </select>
      </label>
      <div style={{ display: 'flex', marginTop: 3 }}>
        <div style={{ flex: 'none' }}>
          <div style={{ ...tracks, color: inkMuted, lineHeight: head + 'px' }}>
            <span>{de ? 'Kohorte' : 'Joined'}</span><span style={cell}>Start</span>
          </div>
          {names.map(({ id, name, size }) => <div key={id} style={{ ...tracks, height }}>
            <span style={{ ...cell, textAlign: 'left', paddingLeft: 0 }} title={name}>{name}</span>
            <span style={{ ...cell, background: grid, borderBottom: '1px solid ' + paper }}>{size}</span>
          </div>)}
        </div>
        <div ref={scroller} data-bp-scroll="" className="bp-scroll" style={{ overflowX: 'auto', scrollbarWidth: 'thin', minWidth: 0, scrollSnapType: 'x proximity' }}>
          <div style={{ display: 'flex', position: 'relative', width: matrix.size.width }}>
            {periods.map(p => <button key={p.periodId} type="button" ref={p === selected ? heading : undefined}
              aria-pressed={p === selected} onClick={() => pick(p.periodId)}
              style={{ ...cell, scrollSnapAlign: 'start', cursor: 'pointer', font: 'inherit', fontWeight: p === selected ? 600 : 400, color: p === selected ? ink : inkMuted,
                width: pitch, height: head, background: 'transparent', border: 0, borderBottom: '2px solid ' + (p === selected ? ink : 'transparent'), outlineOffset: -2 }}>
              {p.periodLabel}
            </button>)}
          </div>
          <div style={{ width: matrix.size.width }}>{draw(matrix)}</div>
        </div>
      </div>
      <div style={{ ...line, borderTop: '1px solid ' + grid }} aria-live="polite">
        <span>{unit} {t}{latest && ' · ' + latest.name}</span>
        {active != null && denominator != null && <span style={{ color: ink }}>{count(active)} {de ? 'von' : 'of'} {count(denominator)}</span>}
      </div>
    </div>
  </div>;
}
