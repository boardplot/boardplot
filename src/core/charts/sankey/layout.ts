import { a11yDescription } from '../../a11yDescription';
/**
 * Sankey. Flows run left to right from sources to ends, in columns (stages).
 * A node's bar is as tall as its flow, max(in, out); a ribbon is as wide as
 * its link. One scale serves every column. Node order per column comes from
 * a deterministic crossing reduction (geometry.ts), long links run through
 * waypoints, and small nodes fold into Other (normalize.ts).
 *
 * Labels: name and bold value beside each node. The first column's labels
 * sit in a left gutter, the last column's in a right gutter, the others to
 * the right of their node over the ribbons, on a halo. A narrow chart gives
 * up a gutter and sets those labels inside too. A column's labels spread
 * vertically in node order; one that cannot fit goes to the note with its value.
 */

import { chartPalette } from '../chartEnv';
import { structureCount } from '../../structureCounts';
import { authoredNotes, fixedPlotChrome, frameTextOptions, solveFrame } from '../../frame';
import { shareSetFormatter } from '../../format';
import { formatterFromExample, seriesRasterFormatter } from '../../formatSpec';
import { round2, type Rect } from '../../geometry';
import { pushAll } from '../../arrays';
import { generatedIdWarnings } from '../../schema/generatedColumns';
import { labelsToNodes } from '../../label/emit';
import { commitClaims, createOccupiedIndex } from '../../label/occupied';
import { labelCtx, PRIORITY, solveLabels, type LabelRequest } from '../../label/solver';
import { resolveHighlight, resolveSize } from '../../normalize/shared';
import { chartSizing, heightOmitted, resolveSizing } from '../../sizing';
import { widthsThatFit } from '../../generatedWidths';
import { TARGET_SIZE, type TargetSizeOptions } from '../../target';
import { spread1DResult } from '../../collide';
import { defaultMeasurer, graphemes, type FontSpec, type TextMeasurer } from '../../text';
import { canvasMargin, emphasisWeight, markRolePaint, panelTypeClass, resolveTheme, seriesPaint, themeForWidth } from '../../theme';
import type { Id } from '../../types/cell';
import type { Geometry, LintWarning, Paint, SceneNode, ShownTexts } from '../../types/scene';
import { composedTextRole } from '../../textRole';
import { isOthersFill, othersSeparation } from '../../markVisibility';
import { layer, orderColumns, placeNodes, ribbonPath, segmentBands, weightedCrossings, type NodeBox, type RibbonPiece } from './geometry';
import { sankeyGraph, sankeyShareFormat, type GraphNode } from './normalize';
import type { SankeyData, SankeyDerived, SankeyLinkDerived, SankeyMarks, SankeyNodeDerived, SankeyOptions } from './types';
import { ribbonPaint } from '../../paints/sankey';

/** Air between a node bar and its label. */
const LABEL_GAP = 6;
/** Air between two labels of one column. */
const LABEL_STACK_GAP = 2;
/** The air a column with room keeps, so two labels do not read as the lines of one. It gives way before a label is lost. */
const LABEL_STACK_AIR = 6;
/** A gutter takes at most this share of the plot width. */
const GUTTER_SHARE = 0.3;
/** Air under the stage headers, and between two of them. */
const HEADER_GAP = 8;
/** An unpinned plot is about this plus a third of the width tall, as a treemap's. */
const CONTENT_BASE = 120;
/** The narrowest node gap before the chart needs more height. */
const MIN_NODE_GAP = 2;
/** The narrowest run a ribbon takes between two bars, so a gutter never squeezes the flows out. */
const MIN_RIBBON_W = 24;
/** A word longer than its line breaks with a hyphen, keeping this many letters on each side. */
const BREAK_KEEP = 3;

/** One node's label: one line ("Paid search 420") or name lines over a bold value line. */
interface LabelText { lines: string[]; oneLine: boolean; w: number; h: number }

export function layoutSankey(data: SankeyData, options: SankeyOptions = {}): Geometry<SankeyMarks, SankeyDerived> {
  if (options.columnOverrides === undefined) return layoutSankeyPass(data, options);
  const pinned = (options as TargetSizeOptions)[TARGET_SIZE]?.fixed.height ?? !heightOmitted(options.size);
  return widthsThatFit(options, (next) => layoutSankeyPass(data, next), pinned, {
    hidden: (geometry) => geometry.labels.filter((label) => label.hidden !== undefined && label.hidden !== 'redundant').length,
  })!;
}

/** `whole` false skips the search for a form that keeps every name whole. */
function layoutSankeyPass(data: SankeyData, options: SankeyOptions, whole = true): Geometry<SankeyMarks, SankeyDerived> {
  const warnings: LintWarning[] = [];
  const size = resolveSize(options.size, options.target);
  const theme = themeForWidth(resolveTheme(options.theme), panelTypeClass(options) ?? size.width);
  const palette = chartPalette(theme, options.palette, warnings);
  const measure = options.measure ?? defaultMeasurer;
  const locale = options.locale?.language;

  // ---- graph: nodes, links, columns, order ----
  const graph = sankeyGraph(data, options);
  warnings.push(...graph.warnings);
  const { nodes, links, columnCount } = graph;
  const layered = layer(nodes, links);
  const order = orderColumns(layered.nodes, layered.segments, columnCount, graph.order);
  const realOrder = order.map((column) => column.filter((node) => node < nodes.length));
  const columnTotal = realOrder.map((column) => column.reduce((sum, node) => sum + nodes[node]!.value, 0));

  // ---- paints ----
  // Neutral by default. An explicit linkColor with no highlight keeps the palette: one step per
  // colour-side node id, in drawn order. A highlight steps every other node back to neutral.
  const linkColor = options.linkColor ?? 'source';
  const highlights = new Set(resolveHighlight(options.highlight));
  const paletteLook = options.linkColor !== undefined && highlights.size === 0;
  const colouring = new Set(links.map((link) => (linkColor === 'source' ? link.source : link.target)));
  const stepOf = new Map<Id, number>();
  if (paletteLook) {
    for (const column of realOrder) {
      for (const node of column) {
        const own = nodes[node]!;
        if (!own.other && colouring.has(node) && !stepOf.has(own.id)) stepOf.set(own.id, stepOf.size);
      }
    }
  }
  // A node that colours no link draws neutral, unless its id colours links in another stage.
  const paintOf = (node: GraphNode): Paint => {
    if (node.fill) return { css: node.fill };
    if (node.colorRole) return markRolePaint(node.colorRole, true);
    if (node.other) return { token: 'othersMark' };
    if (highlights.has(node.id)) return { token: 'focus' };
    const step = stepOf.get(node.id);
    return step === undefined ? { token: 'neutralMark' } : seriesPaint(step, palette ? options.palette : undefined);
  };
  const paints = nodes.map(paintOf);
  // Node marks are owned by stage-qualified keys, so the shared id check cannot match a highlight: check the node ids here.
  for (const id of highlights) {
    if (nodes.some((node) => !node.other && node.id === id)) continue;
    warnings.push({
      code: 'highlight-unknown-id', severity: 'warn',
      message: `highlight '${id}' names no node of this chart and emphasises nothing`,
      suggest: `highlight a node id: ${[...new Set(nodes.filter((node) => !node.other).map((node) => node.id))].slice(0, 20).join(', ')}`,
      field: ['options', 'highlight'],
    });
  }
  const steps = stepOf.size;
  const paletteLength = theme.color.series.length;
  if (steps > paletteLength && nodes.every((node) => !node.fill && !node.colorRole)) {
    warnings.push({
      code: 'sankey-colors-shared', severity: 'info',
      message: `${steps} nodes colour links, and the palette has ${paletteLength} colours, so some nodes share a colour`,
      suggest: 'Set nodes[].fill or nodes[].colorRole on the nodes that matter, or fold small nodes with other.share.',
    });
  }

  // ---- formats: one precision for the node values, one for the shares ----
  const nodeValue = options.nodeValue ?? 'value';
  const percentExample = sankeyShareFormat(options);
  const valueExample = percentExample ? undefined : options.format;
  const values = nodes.map((node) => node.value);
  // Node and link values are one set (a sum joins its parts): one scale word, so no label steps down to its own.
  const valueSet = [...values, ...links.map((link) => link.value)];
  const numberFormat = seriesRasterFormatter(valueExample, valueSet, locale, options.unit);
  const fmt = numberFormat.fmt;
  const shareOf = (node: GraphNode) => (columnTotal[node.column]! > 0 ? (node.value / columnTotal[node.column]!) * 100 : 0);
  const shareFmt = percentExample ? formatterFromExample(percentExample, locale) : shareSetFormatter(nodes.map(shareOf), locale).format;
  const valueText = (node: GraphNode): string => {
    const share = shareFmt(shareOf(node));
    return nodeValue === 'share' ? share : nodeValue === 'value-share' ? `${fmt(node.value)} (${share})` : fmt(node.value);
  };
  /** The record values a node's label prints (ShownTexts), as valueText sets them; with labels off, the value it would print. */
  const shownOf = (node: GraphNode): ShownTexts => {
    const share = shareFmt(shareOf(node));
    return nodeValue === 'share' ? { 'share.percent': share } : nodeValue === 'value-share' ? { value: fmt(node.value), 'share.percent': share } : { value: fmt(node.value) };
  };
  // nodeValue false stops the printing only: the mark keeps valueText for hover and records.
  const printsValue = nodeValue !== false;

  let occupied = createOccupiedIndex({ x: 0, y: 0, w: size.width, h: size.height });
  const margin = { ...canvasMargin(theme, size.width), ...options.margin };
  const footnotes = authoredNotes(options);
  const frame = solveFrame({ size, margin, ...frameTextOptions(options), footnotes, theme, measure }, occupied);
  fixedPlotChrome(frame);
  const plot = frame.plot;

  // ---- fonts ----
  const nameFont: FontSpec = { family: theme.type.family, ...theme.type.label };
  const valueFont: FontSpec = { ...nameFont, weight: emphasisWeight(theme) };
  const headerFont: FontSpec = { family: theme.type.family, ...theme.type.axis };
  const lineH = measure('0', nameFont).height;
  const headerLineH = measure('0', headerFont).height;
  const textW = (text: string, font: FontSpec) => measure(text, font).width;
  const barW = size.width >= 480 ? 8 : 6;

  // ---- labels: the narrowest box each node can take, and its box at a width ----
  const nameOf = (node: GraphNode) => node.label;
  const minLabelW = (node: GraphNode): number => Math.max(printsValue ? textW(valueText(node), valueFont) : 0, narrowestName(nameOf(node), nameFont, measure));
  const labelAt = (node: GraphNode, width: number): LabelText => {
    if (!printsValue) {
      const name = textW(nameOf(node), nameFont);
      if (name <= width) return { lines: [nameOf(node)], oneLine: true, w: name, h: lineH };
      const lines = wrapName(nameOf(node), nameFont, width, measure);
      return { lines, oneLine: false, w: Math.max(...lines.map((line) => textW(line, nameFont))), h: lineH * lines.length };
    }
    const value = valueText(node);
    const one = textW(`${nameOf(node)} `, nameFont) + textW(value, valueFont);
    if (one <= width) return { lines: [`${nameOf(node)} ${value}`], oneLine: true, w: one, h: lineH };
    const nameLines = wrapName(nameOf(node), nameFont, width, measure);
    const w = Math.max(textW(value, valueFont), ...nameLines.map((line) => textW(line, nameFont)));
    return { lines: [...nameLines, value], oneLine: false, w, h: lineH * (nameLines.length + 1) };
  };
  const naturalW = (node: GraphNode) => (printsValue ? textW(`${nameOf(node)} `, nameFont) + textW(valueText(node), valueFont) : textW(nameOf(node), nameFont));
  const columnNeed = realOrder.map((column) => Math.max(0, ...column.map((node) => minLabelW(nodes[node]!))));
  const columnNatural = realOrder.map((column) => Math.max(0, ...column.map((node) => naturalW(nodes[node]!))));
  const last = columnCount - 1;

  // ---- horizontal form: both gutters, then the right gutter alone, then the left, then none ----
  type Form = { left: boolean; right: boolean };
  const automaticGutter = (c: number) => Math.max(columnNeed[c]!, Math.min(columnNatural[c]!, plot.w * GUTTER_SHARE));
  const authoredGutter = (id: 'first' | 'last') => options.columnOverrides?.[id]?.width;
  // An authored gutter beats the share. It stays at least as wide as its labels' floor, and leaves the columns and ribbons their room.
  const gutterRoom = plot.w - barW - 2 * LABEL_GAP - Math.max(1, last) * Math.max(barW + MIN_RIBBON_W,
    ...realOrder.map((_, c) => (c > 0 && c < last ? columnNeed[c]! + barW + 2 * LABEL_GAP : 0)));
  const sideGutter = (c: number, other: number) => {
    const wanted = authoredGutter(c === 0 ? 'first' : 'last');
    if (wanted === undefined) return automaticGutter(c);
    const otherWanted = authoredGutter(other === 0 ? 'first' : 'last');
    return Math.max(columnNeed[c]!, Math.min(wanted, gutterRoom - (otherWanted === undefined ? automaticGutter(other) : Math.max(columnNeed[other]!, Math.min(otherWanted, gutterRoom / 2)))));
  };
  const gutterW = (c: number) => (c === 0 || c === last ? sideGutter(c, c === 0 ? last : 0) : automaticGutter(c));
  const plan = (form: Form) => {
    const gl = form.left ? gutterW(0) + LABEL_GAP : 0;
    const gr = form.right ? gutterW(last) + LABEL_GAP : 0;
    const spacing = (plot.w - gl - gr - barW) / Math.max(1, last);
    // Inside labels: right of their bar; the last column's go left of it without a right gutter,
    // and then share the last gap with the column before.
    const budget = realOrder.map((_, c) => {
      if (c === 0 && form.left) return gutterW(0);
      if (c === last && form.right) return gutterW(last);
      const shared = (c === last || c === last - 1) && !form.right && last >= 1;
      return shared ? (spacing - barW - 3 * LABEL_GAP) / 2 : spacing - barW - 2 * LABEL_GAP;
    });
    const fits = spacing - barW >= MIN_RIBBON_W && budget.every((b, c) => b >= columnNeed[c]! - 0.01);
    return { form, gl, gr, spacing, budget, fits };
  };
  const forms: Form[] = [{ left: true, right: true }, { left: false, right: true }, { left: true, right: false }, { left: false, right: false }];
  const plans = forms.map(plan);
  // The first labels go on the flow when that keeps every word whole. An authored gutter keeps its form.
  const columnWord = realOrder.map((column) => Math.max(0, ...column.flatMap((node) => nameOf(nodes[node]!).split(/\s+/).map((word) => textW(word, nameFont)))));
  const firstFit = plans.find((p) => p.fits) ?? plans[plans.length - 1]!;
  const chosen = (!whole || options.columnOverrides ? undefined : plans.slice(0, 2).find((p) => p.fits && p.budget.every((b, c) => b >= columnWord[c]!))) ?? firstFit;
  if (options.columnOverrides) {
    pushAll(warnings, generatedIdWarnings('sankey', 'columnOverrides', options.columnOverrides, [...(chosen.form.left ? ['first'] : []), ...(chosen.form.right ? ['last'] : [])]));
    const capped = (chosen.form.left && (authoredGutter('first') ?? 0) > gutterW(0)) || (chosen.form.right && (authoredGutter('last') ?? 0) > gutterW(last));
    const floored = (chosen.form.left && (authoredGutter('first') ?? Infinity) < columnNeed[0]!) || (chosen.form.right && (authoredGutter('last') ?? Infinity) < columnNeed[last]!);
    if (floored) warnings.push({ code: 'generated-column-width-floored', severity: 'warn', field: ['options', 'columnOverrides'],
      message: 'an authored gutter width is narrower than its longest word, so it was raised', suggest: 'Use a larger width, or leave the width out.' });
    if (capped) warnings.push({ code: 'generated-column-width-capped', severity: 'warn', field: ['options', 'columnOverrides'],
      message: `the authored gutter widths leave too little of the ${Math.round(plot.w)} px plot for the flows, so they were reduced`, suggest: 'Use smaller widths, or give the chart more width.' });
  }
  // The width at which the last form fits: every column gap holds its labels.
  const insideNeed = Math.max(...realOrder.map((_, c) => {
    const shared = (c === last || c === last - 1) && last >= 1;
    return shared ? 2 * columnNeed[c]! + barW + 3 * LABEL_GAP : columnNeed[c]! + barW + 2 * LABEL_GAP;
  }));
  const minPlotW = barW + Math.max(1, last) * Math.max(insideNeed, barW + MIN_RIBBON_W);
  const columnX = (c: number) => plot.x + chosen.gl + c * chosen.spacing;
  const side = (c: number): 'left' | 'right' => ((c === 0 && chosen.form.left) || (c === last && !chosen.form.right) ? 'left' : 'right');

  // ---- stage headers: one row above the plot ----
  const headersAt = (tight: boolean) => {
    const list = graph.columns.flatMap((column, c) => {
      if (column.label === undefined) return [];
      const lines = wrapName(column.label, headerFont, tight ? chosen.spacing - HEADER_GAP : Math.max(columnNeed[c]!, chosen.spacing - HEADER_GAP), measure);
      const w = Math.max(...lines.map((line) => textW(line, headerFont)));
      const align = c === 0 && !(tight && chosen.form.left) ? 'start' as const : c === last && !(tight && chosen.form.right) ? 'end' as const : 'middle' as const;
      const x = align === 'start' ? columnX(c) : align === 'end' ? columnX(c) + barW - w : columnX(c) + (barW - w) / 2;
      return [{ c, lines, w, align, x: Math.max(plot.x, Math.min(x, plot.x + plot.w - w)) }];
    });
    if (tight) spread1DResult(list.map(({ x, w }) => ({ desired: x + w / 2, size: w })), [plot.x, plot.x + plot.w], HEADER_GAP).positions.forEach((at, i) => { list[i]!.x = at - list[i]!.w / 2; });
    return list;
  };
  // Headings that would run into each other wrap to the space between stages, stand centred over a gutter's bar, and move apart.
  const loose = headersAt(false);
  const headers = loose.some((header, i) => i > 0 && header.x - loose[i - 1]!.x - loose[i - 1]!.w < HEADER_GAP) ? headersAt(true) : loose;
  const headerRows = Math.max(0, ...headers.map((header) => header.lines.length));
  const headerH = headerRows > 0 ? headerRows * headerLineH + HEADER_GAP : 0;

  // ---- vertical: the plot the labels want, unpinned ----
  const labelsIn = (form: typeof chosen) => realOrder.map((column, c) => column.map((node) => labelAt(nodes[node]!, form.budget[c]!)));
  const labelsAt = labelsIn(chosen);
  // Whole names take fewer lines. The plot keeps the height of the broken ones, so no ribbon gets too thin for its value.
  const stackNeed = Math.max(...[labelsAt, ...(chosen === firstFit ? [] : [labelsIn(firstFit)])].flat().map((column) => column.reduce((sum, label) => sum + label.h + LABEL_STACK_GAP, -LABEL_STACK_GAP)));
  const busiest = Math.max(...order.map((column) => column.length));
  const automatic = (options as TargetSizeOptions)[TARGET_SIZE]?.fixed.height === false && panelTypeClass(options) === undefined;
  const wantPlotH = headerH + Math.max(stackNeed, (busiest - 1) * MIN_NODE_GAP + busiest, automatic ? Math.round(CONTENT_BASE + size.width / 3) : 0);
  const hardPlotH = headerH + Math.max((busiest - 1) * MIN_NODE_GAP + busiest, lineH);
  const wanted = automatic ? wantPlotH : hardPlotH;
  if (wanted > plot.h) {
    frame.frame.plotMinHeight = Math.max(frame.frame.plotMinHeight ?? 0, Math.ceil(size.height + (frame.deficit ?? 0) + wanted - plot.h));
  }
  const top = plot.y + headerH;
  const height = Math.max(1, plot.h - headerH);
  const gap = Math.max(MIN_NODE_GAP, Math.min(12, 0.04 * height, (height - busiest) / Math.max(1, busiest - 1)));

  // ---- nodes and ribbons ----
  const { boxes, scale } = placeNodes(order, layered.nodes, layered.segments, height, gap);
  const bands = segmentBands(layered.segments, boxes, scale);
  const box = (node: number): NodeBox => ({ y0: top + boxes[node]!.y0, y1: top + boxes[node]!.y1 });
  const scene: SceneNode[] = [...frame.nodes];
  const marks: SankeyMarks = { nodes: [], links: [] };
  // An unset linkColor lets the first end the author coloured (fill, colorRole or highlight) colour the ribbon; else neutral.
  const authored = (node: number) => !!(nodes[node]!.fill || nodes[node]!.colorRole || (!nodes[node]!.other && highlights.has(nodes[node]!.id)));
  const linkPaint = (link: { source: number; target: number }): Paint => {
    if (options.linkColor !== undefined) return paints[linkColor === 'source' ? link.source : link.target]!;
    const end = authored(link.source) ? link.source : authored(link.target) ? link.target : undefined;
    return end === undefined ? { token: 'neutralMark' } : paints[end]!;
  };
  const nodeName = (node: GraphNode) => (node.stage !== undefined && graph.columns[node.column]?.label !== undefined ? `${node.label} (${graph.columns[node.column]!.label})` : node.label);
  // Thick ribbons first, so a thin one stays visible where they overlap.
  const drawOrder = links.map((_, i) => i).sort((a, b) => links[b]!.value - links[a]!.value || links[a]!.first - links[b]!.first);
  for (const i of drawOrder) {
    const link = links[i]!;
    const pieces: RibbonPiece[] = layered.chains[i]!.map((s) => {
      const segment = layered.segments[s]!;
      const from = layered.nodes[segment.source]!.column;
      const virtualFrom = segment.source >= nodes.length;
      return {
        x0: columnX(from) + (virtualFrom ? 0 : barW), x1: columnX(from + 1),
        sy: top + bands[s]!.sy, ty: top + bands[s]!.ty,
      };
    });
    // A waypoint is crossed level over the width of a bar.
    for (let k = 1; k < pieces.length; k++) pieces[k]!.x0 = pieces[k - 1]!.x1 + barW;
    const nodeId = `mark:link:${link.key}`;
    scene.push({
      t: 'path', id: nodeId, d: ribbonPath(pieces, link.value * scale, round2),
      // The Others fill is already a pale tint: translucent it would vanish.
      fill: isOthersFill(linkPaint(link)) ? linkPaint(link) : ribbonPaint(linkPaint(link)),
      owner: { segmentId: link.key }, part: 'sankeyLink',
      display: { value: fmt(link.value), shows: { value: fmt(link.value) } },
    });
    const mid = pieces[Math.floor((pieces.length - 1) / 2)]!;
    const midY = pieces.length % 2 === 1 ? (mid.sy + mid.ty) / 2 : mid.ty;
    marks.links.push({ key: link.key, nodeId, at: { x: round2(pieces.length % 2 === 1 ? (mid.x0 + mid.x1) / 2 : mid.x1 + barW / 2), y: round2(midY + (link.value * scale) / 2) } });
  }
  realOrder.forEach((column, c) => {
    for (const node of column) {
      const own = nodes[node]!;
      const b = box(node);
      const rect: Rect = { x: round2(columnX(c)), y: round2(b.y0), w: barW, h: round2(Math.max(b.y1 - b.y0, 0.5)) };
      const nodeId = `mark:node:${own.key}`;
      const fill = paints[node]!, sep = othersSeparation(fill, theme);
      scene.push({
        t: 'rect', id: nodeId, rect, fill, ...(sep ? { stroke: sep.stroke, strokeWidth: sep.strokeWidth } : {}),
        ...(isOthersFill(fill) ? { separation: { fill, backing: { token: 'background' } as const } } : {}),
        owner: { categoryId: own.key }, part: 'sankeyNode', display: { value: valueText(own), shows: shownOf(own) },
      });
      occupied.claim(rect, 'mark', { categoryId: own.key }, 'sankeyNode');
      marks.nodes.push({ key: own.key, nodeId, rect });
    }
  });

  // ---- labels: spread per column in node order; what does not fit goes to the note ----
  const valueLines = new Map<Id, number>();
  const oneLine = new Map<Id, { text: string; weight?: number }[]>();
  const sides = new Map<Id, 'left' | 'right'>();
  const seat = (air: number) => {
    const requests: LabelRequest[] = [];
    const leaders = new Map<Id, { x: number; y: number }>();
    realOrder.forEach((column, c) => {
      const where = side(c);
      const outside = (c === 0 && chosen.form.left) || (c === last && chosen.form.right);
      const texts = labelsAt[c]!;
      // Drop the smallest nodes' labels until the column holds the rest.
      const shown = new Set(column.map((_, k) => k));
      const stackOf = () => [...shown].reduce((sum, k) => sum + texts[k]!.h + LABEL_STACK_GAP, -LABEL_STACK_GAP);
      const bySize = column.map((node, k) => ({ k, value: nodes[node]!.value, first: nodes[node]!.first })).sort((a, b) => a.value - b.value || b.first - a.first);
      for (const { k } of bySize) {
        if (stackOf() <= height || shown.size === 0) break;
        shown.delete(k);
      }
      const kept = column.map((node, k) => ({ node, k })).filter(({ k }) => shown.has(k));
      const gap = Math.min(air, LABEL_STACK_GAP + Math.max(0, height - stackOf() - 1) / Math.max(1, kept.length - 1));
      const spread = spread1DResult(kept.map(({ node, k }) => {
        const b = box(node);
        return { desired: (b.y0 + b.y1) / 2, size: texts[k]!.h };
      }), [top, top + height], gap);
      column.forEach((node, k) => {
        const own = nodes[node]!;
        const text = texts[k]!;
        const id = `node:${own.key}`;
        const owner = { categoryId: own.key };
        const priority = PRIORITY.interior + round2(shareOf(own));
        const note = printsValue ? `${nodeName(own)} ${valueText(own)}` : nodeName(own);
        if (!shown.has(k)) {
          requests.push({ id, kind: 'item', owner, text: note, lines: [note], ...(printsValue ? { shows: shownOf(own) } : {}), font: nameFont, priority, redundant: true, suppressedAs: 'density', candidates: [], noteText: note, owed: true });
          return;
        }
        const at = spread.positions[kept.findIndex((entry) => entry.k === k)]!;
        const b = box(node);
        const x = where === 'left' ? columnX(c) - LABEL_GAP - text.w : columnX(c) + barW + LABEL_GAP;
        const rect = { x, y: at - text.h / 2, w: text.w, h: text.h };
        if (printsValue) {
          if (text.oneLine) oneLine.set(id, [{ text: `${nameOf(own)} ` }, { text: valueText(own), weight: valueFont.weight }]);
          else valueLines.set(id, text.lines.length - 1);
        }
        // A label moved off its node's height gets a leader from the bar.
        sides.set(id, where);
        if (at < b.y0 - 1 || at > b.y1 + 1) leaders.set(id, { x: where === 'left' ? columnX(c) : columnX(c) + barW, y: Math.min(Math.max(at, b.y0), b.y1) });
        requests.push({
          id, kind: 'item', owner, text: text.lines.join(' '), lines: text.lines, ...(printsValue ? { shows: shownOf(own) } : {}), font: nameFont, priority, noteText: note, owed: true,
          candidates: [{ slot: outside ? 'outside' : 'inside', rect, penalty: 0, pad: 0, outsidePlot: outside, ...(outside ? {} : { needsBacking: true }) }],
        });
      });
    });
    // A ribbon at least one line high prints its value at its arriving end, right aligned to the next bar, unless the node label there prints the same count.
    if ((options.linkValue ?? 'large') === 'large') {
      const flowH = measure('0', headerFont).height;
      links.forEach((link, i) => {
        if (link.value * scale < flowH) return;
        const s = layered.chains[i]!.at(-1)!;
        const from = layered.nodes[layered.segments[s]!.source]!.column;
        const text = fmt(link.value);
        // The only inflow of a node reads the node's own label, so printing it twice side by side adds nothing. A label that prints a share only does not carry the count.
        if (nodeValue !== 'share' && printsValue && text === fmt(nodes[layered.segments[s]!.target]!.value)) return;
        const w = textW(text, headerFont);
        const x = columnX(from + 1) - LABEL_GAP - w;
        if (x < columnX(from) + barW + LABEL_GAP) return;
        const rect = { x, y: top + bands[s]!.ty + (link.value * scale - flowH) / 2, w, h: flowH };
        requests.push({
          id: `flow:${link.key}`, kind: 'tick', owner: { segmentId: link.key }, text, lines: [text], shows: { value: text }, font: headerFont,
          priority: PRIORITY.interior / 2 + link.value * scale / 100, align: 'end', quietWhenCrowded: true,
          candidates: [{ slot: 'inside', rect, penalty: 0, pad: 0, needsBacking: true }],
        });
      });
    }
    for (const { c, lines, w, align, x } of headers) {
      requests.push({
        id: `stage:${graph.columns[c]!.id ?? c}`, kind: 'axisTitle', owner: {}, text: lines.join(' '), lines, font: headerFont, priority: PRIORITY.reference, align,
        candidates: [{ slot: 'header', rect: { x, y: plot.y, w, h: lines.length * headerLineH }, penalty: 0, pad: 0 }],
      });
    }

    const claims = createOccupiedIndex({ x: 0, y: 0, w: size.width, h: size.height });
    commitClaims(claims, occupied);
    return { leaders, claims, solved: solveLabels(requests, claims, labelCtx(theme, size, options, { measure, plot, labelPad: 2 })) };
  };
  const drawnOf = (seated: ReturnType<typeof seat>) => seated.solved.placed.filter((label) => !label.hidden).length;
  const airy = seat(LABEL_STACK_AIR);
  const close = airy.solved.placed.some((label) => label.hidden) ? seat(LABEL_STACK_GAP) : airy;
  const { solved, leaders, claims } = drawnOf(close) > drawnOf(airy) ? close : airy;
  occupied = claims;
  warnings.push(...solved.warnings);
  for (const label of solved.placed) {
    const from = leaders.get(label.id);
    if (!from || label.hidden) continue;
    const end = { x: sides.get(label.id) === 'left' ? label.rect.x + label.rect.w + 2 : label.rect.x - 2, y: label.rect.y + label.rect.h / 2 };
    label.leader = { d: `M${round2(from.x)} ${round2(from.y)}L${round2(end.x)} ${round2(end.y)}`, curved: false };
  }
  const labelNodes = labelsToNodes(theme, solved.placed, (label) => (label.kind === 'axisTitle' || label.id.startsWith('flow:') ? headerFont : nameFont)).flatMap((node): SceneNode[] => {
    if (node.t !== 'text' || !node.id.startsWith('label:')) return [node];
    const id = node.id.slice('label:'.length);
    const label = solved.placed.find((l) => l.id === id)!;
    if (label.kind === 'axisTitle') {
      const x = label.align === 'end' ? label.rect.x + label.rect.w : label.align === 'middle' ? label.rect.x + label.rect.w / 2 : label.rect.x;
      return [{ ...node, x, align: label.align ?? 'start', ink: { token: 'inkMuted' }, part: 'stageHeader', role: 'category' }];
    }
    if (id.startsWith('flow:')) return [{ ...node, halo: true, x: label.rect.x + label.rect.w, align: 'end', ink: { token: 'inkMuted' }, role: 'value' }];
    const left = sides.get(id) === 'left';
    const x = left ? label.rect.x + label.rect.w : label.rect.x;
    const align = left ? 'end' : 'start';
    const halo = label.slot === 'inside' ? { halo: true } : {};
    const runs = oneLine.get(id);
    if (runs) return [{ ...node, ...halo, x, align, runs, role: composedTextRole(label.text) }];
    if (!printsValue) return [{ ...node, ...halo, x, align, role: 'category' }];
    const head = valueLines.get(id)!;
    // The name lines print no value: the shown texts stay on the value line.
    const { display: _shows, ...nameNode } = node;
    return [
      { ...nameNode, ...halo, x, align, y: label.rect.y, lines: label.lines.slice(0, head), role: 'category' },
      { ...node, ...halo, id: `${node.id}:value`, x, align, y: label.rect.y + head * lineH, lines: [label.lines[head]!], font: valueFont, role: 'value' },
    ];
  });
  scene.push(...labelNodes);
  marks.nodes.forEach((mark) => { mark.labelNodeId = solved.placed.find((l) => l.owner.categoryId === mark.key && !l.hidden && l.kind === 'item')?.nodeId; });

  // ---- derived, a11y, sizing ----
  const nodesDerived: SankeyNodeDerived[] = realOrder.flat().map((node) => {
    const own = nodes[node]!;
    return {
      key: own.key, id: own.id, ...(own.stage !== undefined ? { stage: own.stage } : {}), label: own.label, column: own.column,
      value: clean(own.value), in: clean(own.in), out: clean(own.out), share: clean(shareOf(own)),
      ...(own.members ? { members: own.members.map((member) => ({ ...member, value: clean(member.value) })) } : {}),
    };
  });
  const linksDerived: SankeyLinkDerived[] = links.map((link) => ({
    key: link.key, source: nodes[link.source]!.key, target: nodes[link.target]!.key, value: clean(link.value),
    shareOfSource: clean(nodes[link.source]!.out > 0 ? (link.value / nodes[link.source]!.out) * 100 : 0),
    shareOfTarget: clean(nodes[link.target]!.in > 0 ? (link.value / nodes[link.target]!.in) * 100 : 0),
  }));
  const { total } = graph;
  const minWidth = Math.ceil(size.width - plot.w + minPlotW);
  const geometry: Geometry<SankeyMarks, SankeyDerived> = {
    type: 'sankey', size,
    sizing: resolveSizing({ ...chartSizing('sankey'), compactFloor: undefined, minWidth: 0, minHeight: 0 }, size, {
      minWidth: chosen.fits ? 0 : minWidth,
      minHeight: Math.ceil(size.height - plot.h + hardPlotH),
    }),
    plot, scene, labels: solved.placed, axes: [], annotations: [], frame: frame.frame, marks,
    derived: {
      total: clean(total),
      stages: graph.columns.map((column, c) => ({ ...(column.id !== undefined ? { id: column.id, label: column.label } : {}), column: c, total: clean(columnTotal[c]!) })),
      nodes: nodesDerived, links: linksDerived,
      crossings: clean(weightedCrossings(order, layered.segments, layered.nodes)),
      formatsShares: percentExample !== undefined,
    },
    a11y: a11yDescription(options, 'Sankey', [structureCount('flows', links.length, undefined, options), structureCount('nodes', nodes.length, undefined, options)]),
    warnings, debug: { occupied: occupied.snapshot(), decisions: solved.decisions },
  };
  // A whole name never costs a label or a flow value that the first form that fits prints.
  if (chosen !== firstFit) {
    const plain = layoutSankeyPass(data, options, false);
    const hidden = new Set(geometry.labels.filter((label) => label.hidden).map((label) => label.id));
    if (plain.labels.some((label) => !label.hidden && hidden.has(label.id))) return plain;
  }
  return geometry;

}
/** The narrowest width a name wraps to: its widest word, or a hyphenated piece of a long word. */
function narrowestName(text: string, font: FontSpec, measure: TextMeasurer): number {
  return Math.max(0, ...text.split(/\s+/).filter(Boolean).map((word) => {
    const chars = graphemes(word);
    if (chars.length < 2 * BREAK_KEEP + 1) return measure(word, font).width;
    // The widest piece when the word breaks into hyphenated pieces of about six letters.
    const piece = Math.max(BREAK_KEEP * 2, Math.ceil(chars.length / Math.ceil(chars.length / 6)));
    return measure(`${chars.slice(0, piece).join('')}-`, font).width;
  }));
}

/** Wrap a name at spaces to `width`; a word wider than the line breaks with a hyphen, never with an ellipsis. */
function wrapName(text: string, font: FontSpec, width: number, measure: TextMeasurer): string[] {
  const fits = (piece: string) => measure(piece, font).width <= width;
  const words = text.split(/\s+/).filter(Boolean).flatMap((word) => {
    const pieces: string[] = [];
    let rest = graphemes(word);
    while (!fits(rest.join('')) && rest.length > 1) {
      // The longest head that fits with its hyphen, keeping BREAK_KEEP letters on each side where it can.
      let cut = rest.length - 1;
      while (cut > 1 && !fits(`${rest.slice(0, cut).join('')}-`)) cut--;
      if (cut >= BREAK_KEEP && rest.length - cut < BREAK_KEEP) cut = Math.max(BREAK_KEEP, rest.length - BREAK_KEEP);
      pieces.push(`${rest.slice(0, cut).join('')}-`);
      rest = rest.slice(cut);
    }
    pieces.push(rest.join(''));
    return pieces;
  });
  const lines: string[] = [];
  for (const word of words) {
    const previous = lines[lines.length - 1];
    if (previous !== undefined && !previous.endsWith('-') && fits(`${previous} ${word}`)) lines[lines.length - 1] = `${previous} ${word}`;
    else lines.push(word);
  }
  return lines;
}

/** Twelve significant digits: drops float sum noise and keeps tiny flows, which fixed decimals would zero. */
function clean(v: number): number {
  return v === 0 ? 0 : Number(v.toPrecision(12));
}
