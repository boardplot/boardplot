import { labelsToNodes } from '../../label/emit';
import { createOccupiedIndex } from '../../label/occupied';
import { solveLabels, type LabelRequest } from '../../label/solver';
import type { TextMeasurer } from '../../text';
import { paintColor } from '../../theme';
import type { Geometry, SceneNode } from '../../types/scene';
import type { Theme } from '../../types/theme';
import type { CohortDerived, CohortMarks } from './types';
import { ruleFormatter } from '../../ruleFormatter';

/** Scroll only the matrix. Retain the fitted frame and the heatmap's own display strings,
 * paints, observation states and record identities. A change of focus never refits the cells. */
export function cohortWindow(chart: Geometry, theme: Theme, measure: TextMeasurer, language?: string) {
  const { cells } = chart.marks as unknown as CohortMarks;
  const { cohorts, basis } = chart.derived as unknown as CohortDerived;
  const base = new Map(cohorts.map(row => [row.id, row]));
  const count = ruleFormatter(cohorts.map(row => row.base), language, { cell: true });
  const box = chart.frame.plotRect ?? chart.plot;
  // A matrix contains every intersection. Use one row and one column, including sparse visible periods.
  const first = cells[0]!;
  const periods = cells.filter(cell => cell.rowId === first.rowId).sort((a, b) => a.periodIndex - b.periodIndex);
  const rows = cells.filter(cell => cell.periodId === first.periodId).sort((a, b) => a.rect.y - b.rect.y);
  const col = new Map(periods.map((cell, index) => [cell.periodId, index]));
  const row = new Map(rows.map((cell, index) => [cell.rowId, index]));
  const source = new Map(chart.scene.map(node => [node.id, node]));
  const font = { family: theme.type.family, ...theme.type.label, size: Math.max(12, theme.type.footnote.size) };
  const width = (text: string) => Math.ceil(measure(text, font).width);
  const names = rows.map(cell => {
    const data = base.get(cell.rowId);
    return { id: cell.rowId, name: cell.rowLabel, size: data ? count(data.base) : '', data };
  });
  // Reserve the fixed columns before giving every period the same measured width.
  const start = Math.max(48, ...names.map(r => width(r.size) + 10));
  const joined = Math.min(Math.floor(box.w / 3), Math.max(60, ...names.map(r => width(r.name) + 6)));
  const available = box.w - joined - start;
  let min = Math.max(44, ...periods.map(p => width(p.periodLabel) + 12));
  // A repeated rate (and all the future dashes) needs just one measurement.
  const metrics = new Map<string, ReturnType<TextMeasurer>>();
  for (const cell of cells) {
    const text = source.get(cell.nodeId)?.display?.value ?? '–';
    if (!metrics.has(text)) {
      const size = measure(text, font);
      metrics.set(text, size);
      min = Math.max(min, Math.ceil(size.width) + 10);
    }
  }
  const across = Math.max(1, Math.min(periods.length, Math.floor(available / min)));
  const pitch = Math.max(min, Math.floor(available / across));
  const head = Math.max(28, font.size * 2);
  // The selector, heading and selected count each use a line. Leave room for a native scrollbar.
  const height = Math.max(Math.ceil(measure('100%', font).height) + 6, Math.floor((box.h - head * 3 - 18) / rows.length));
  const plot = { x: 0, y: 0, w: pitch * periods.length, h: height * rows.length };
  const requests: LabelRequest[] = [];
  const scene: SceneNode[] = [];
  const moved = cells.map(cell => {
    const node = source.get(cell.nodeId)!;
    const rect = { x: col.get(cell.periodId)! * pitch, y: row.get(cell.rowId)! * height, w: pitch - 1, h: height - 1 };
    if (node.t !== 'rect') return cell;
    scene.push({ ...node, rect });
    const text = node.display?.value ?? '–';
    const { width: w, height: h } = metrics.get(text)!;
    requests.push({
      id: 'point:' + cell.rowId + ':' + cell.periodId, kind: 'point', typeRole: 'label',
      owner: node.owner, text, lines: [text], font, priority: 1,
      candidates: [{ slot: 'insideCenter', rect: { x: rect.x + (rect.w - w) / 2, y: rect.y + (rect.h - h) / 2, w, h },
        penalty: 0, insideFill: paintColor(theme, node.fill), insidePaint: node.fill }],
    });
    return { ...cell, rect };
  });
  const { placed } = solveLabels(requests, createOccupiedIndex(plot), { measure, density: 'full', pins: {}, plot, labelPad: 1 });
  scene.push(...labelsToNodes(theme, placed, () => font, scene));
  const matrix = { ...chart, scene, plot, labels: placed, marks: { cells: moved }, legend: undefined,
    size: { ...chart.size, width: plot.w, height: plot.h }, presentation: undefined };
  const frame = { ...chart, scene: chart.scene.filter(node => node.id.startsWith('frame:')) };
  return { frame, matrix, box, periods, names, count, basis, start, joined, pitch, height, head, font };
}
