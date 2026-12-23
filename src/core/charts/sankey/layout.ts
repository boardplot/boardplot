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

import { a11yDescription } from '../../a11yDescription';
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
import { layer, orderColumns, placeNodes, ribbonPath, segmentBands, weightedCrossings, type RibbonPiece } from './geometry';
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

/** One node's label: one line ("Paid search 420"), or the name lines over a bold value line. */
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
  const colourEnd = options.linkColor ?? 'source';
  const highlights = new Set(resolveHighlight(options.highlight));
  const stepOf = new Map<Id, number>();
  if (options.linkColor !== undefined && highlights.size === 0) {
    const colouring = new Set(links.map((link) => link[colourEnd]));
    for (const node of realOrder.flat()) {
      const own = nodes[node]!;
      if (!own.other && colouring.has(node) && !stepOf.has(own.id)) stepOf.set(own.id, stepOf.size);
    }
  }
  /** The colour the author gave a node: fill, colorRole or highlight. */
  const authoredPaint = (node: GraphNode): Paint | undefined =>
    node.fill ? { css: node.fill } : node.colorRole ? markRolePaint(node.colorRole, true) : !node.other && highlights.has(node.id) ? { token: 'focus' } : undefined;
  // A node that colours no link draws neutral, unless its id colours links in another stage.
  const paints = nodes.map((node): Paint => {
    const step = stepOf.get(node.id);
    return authoredPaint(node) ?? (node.other ? { token: 'othersMark' } : step === undefined ? { token: 'neutralMark' } : seriesPaint(step, palette ? options.palette : undefined));
  });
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
  const paletteLength = theme.color.series.length;
  if (stepOf.size > paletteLength && nodes.every((node) => !node.fill && !node.colorRole)) {
    warnings.push({
      code: 'sankey-colors-shared', severity: 'info',
      message: `${stepOf.size} nodes colour links, and the palette has ${paletteLength} colours, so some nodes share a colour`,
      suggest: 'Set nodes[].fill or nodes[].colorRole on the nodes that matter, or fold small nodes with other.share.',
    });
  }

  // ---- formats: one precision for the node values, one for the shares ----
  const nodeValue = options.nodeValue ?? 'value';
  const percentExample = sankeyShareFormat(options);
  // Node and link values are one set (a sum joins its parts): one scale word, so no label steps down to its own.
  const { fmt } = seriesRasterFormatter(percentExample ? undefined : options.format, [...nodes, ...links].map(({ value }) => value), locale, options.unit);
  const shareOf = (node: GraphNode) => (node.value / columnTotal[node.column]!) * 100;
  const shareFmt = percentExample ? formatterFromExample(percentExample, locale) : shareSetFormatter(nodes.map(shareOf), locale).format;
  /** What a node's label prints of its values, and which record values that shows; with labels off, what it would print. */
  const valueOf = (node: GraphNode): { text: string; shows: ShownTexts } => {
    const share = shareFmt(shareOf(node));
    const value = fmt(node.value);
    return nodeValue === 'share' ? { text: share, shows: { 'share.percent': share } }
      : nodeValue === 'value-share' ? { text: `${value} (${share})`, shows: { value, 'share.percent': share } } : { text: value, shows: { value } };
  };
  // nodeValue false stops the printing only: the mark keeps the text for hover and records.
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
  const minLabelW = (node: GraphNode): number => Math.max(printsValue ? textW(valueOf(node).text, valueFont) : 0, narrowestName(node.label, nameFont, measure));
  const oneLineW = (node: GraphNode) => (printsValue ? textW(`${node.label} `, nameFont) + textW(valueOf(node).text, valueFont) : textW(node.label, nameFont));
  const labelAt = (node: GraphNode, width: number): LabelText => {
    const value = printsValue ? [valueOf(node).text] : [];
    const w = oneLineW(node);
    if (w <= width) return { lines: [[node.label, ...value].join(' ')], oneLine: true, w, h: lineH };
    const names = wrapName(node.label, nameFont, width, measure);
    const lines = [...names, ...value];
    return { lines, oneLine: false, w: Math.max(...value.map((line) => textW(line, valueFont)), ...names.map((line) => textW(line, nameFont))), h: lineH * lines.length };
  };
  const widest = (widthOf: (node: GraphNode) => number) => realOrder.map((column) => Math.max(0, ...column.map((node) => widthOf(nodes[node]!))));
  const columnNeed = widest(minLabelW);
  const columnNatural = widest(oneLineW);
  const last = columnCount - 1;

  // ---- horizontal form: both gutters, then the right gutter alone, then the left, then none ----
  const automaticGutter = (c: number) => Math.max(columnNeed[c]!, Math.min(columnNatural[c]!, plot.w * GUTTER_SHARE));
  const gutterId = (c: number) => (c === 0 ? 'first' : 'last');
  const authoredGutter = (c: number) => options.columnOverrides?.[gutterId(c)]?.width;
  // An authored gutter beats the share. It stays at least as wide as its labels' floor, and leaves the columns and ribbons their room.
  const gutterRoom = plot.w - barW - 2 * LABEL_GAP - last * Math.max(barW + MIN_RIBBON_W,
    ...realOrder.map((_, c) => (c > 0 && c < last ? columnNeed[c]! + barW + 2 * LABEL_GAP : 0)));
  const gutterW = (c: number) => {
    const wanted = authoredGutter(c);
    if (wanted === undefined) return automaticGutter(c);
    const other = last - c;
    const otherWanted = authoredGutter(other);
    return Math.max(columnNeed[c]!, Math.min(wanted, gutterRoom - (otherWanted === undefined ? automaticGutter(other) : Math.max(columnNeed[other]!, Math.min(otherWanted, gutterRoom / 2)))));
  };
  // Inside labels go right of their bar. Without a right gutter the last column's go left of it and share the last gap with the column before.
  const labelsInGap = (c: number, right: boolean) => (c >= last - 1 && !right ? 2 : 1);
  const plans = [[true, true], [false, true], [true, false], [false, false]].map(([left, right]) => {
    const gl = left ? gutterW(0) + LABEL_GAP : 0;
    const spacing = (plot.w - gl - (right ? gutterW(last) + LABEL_GAP : 0) - barW) / last;
    const gutters = [...(left ? [0] : []), ...(right ? [last] : [])];
    const budget = realOrder.map((_, c) => {
      const n = labelsInGap(c, right!);
      return gutters.includes(c) ? gutterW(c) : (spacing - barW - (n + 1) * LABEL_GAP) / n;
    });
    return { gutters, gl, spacing, budget, fits: spacing - barW >= MIN_RIBBON_W && budget.every((b, c) => b >= columnNeed[c]! - 0.01) };
  });
  // The first labels go on the flow when that keeps every word whole. An authored gutter keeps its form.
  const columnWord = widest((node) => Math.max(...node.label.split(/\s+/).map((word) => textW(word, nameFont))));
  const firstFit = plans.find((p) => p.fits) ?? plans[plans.length - 1]!;
  const chosen = (!whole || options.columnOverrides ? undefined : plans.slice(0, 2).find((p) => p.fits && p.budget.every((b, c) => b >= columnWord[c]!))) ?? firstFit;
  const inGutter = (c: number) => chosen.gutters.includes(c);
  if (options.columnOverrides) {
    pushAll(warnings, generatedIdWarnings('sankey', 'columnOverrides', options.columnOverrides, chosen.gutters.map(gutterId)));
    const capped = chosen.gutters.some((c) => (authoredGutter(c) ?? 0) > gutterW(c));
    const floored = chosen.gutters.some((c) => (authoredGutter(c) ?? Infinity) < columnNeed[c]!);
    if (floored) warnings.push({ code: 'generated-column-width-floored', severity: 'warn', field: ['options', 'columnOverrides'],
      message: 'an authored gutter width is narrower than its longest word, so it was raised', suggest: 'Use a larger width, or leave the width out.' });
    if (capped) warnings.push({ code: 'generated-column-width-capped', severity: 'warn', field: ['options', 'columnOverrides'],
      message: `the authored gutter widths leave too little of the ${Math.round(plot.w)} px plot for the flows, so they were reduced`, suggest: 'Use smaller widths, or give the chart more width.' });
  }
  // The width at which the last form fits: every column gap holds its labels.
  const insideNeed = Math.max(...columnNeed.map((need, c) => labelsInGap(c, false) * need + barW + (labelsInGap(c, false) + 1) * LABEL_GAP));
  const minPlotW = barW + last * Math.max(insideNeed, barW + MIN_RIBBON_W);
  const columnX = (c: number) => plot.x + chosen.gl + c * chosen.spacing;

  // ---- stage headers: one row above the plot ----
  const headersAt = (tight: boolean) => {
    const list = graph.columns.flatMap((column, c) => {
      if (column.label === undefined) return [];
      const lines = wrapName(column.label, headerFont, tight ? chosen.spacing - HEADER_GAP : Math.max(columnNeed[c]!, chosen.spacing - HEADER_GAP), measure);
      const w = Math.max(...lines.map((line) => textW(line, headerFont)));
      const align = c === 0 && !(tight && inGutter(0)) ? 'start' as const : c === last && !(tight && inGutter(last)) ? 'end' as const : 'middle' as const;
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
  const stackOf = (labels: { h: number }[]) => labels.reduce((sum, label) => sum + label.h + LABEL_STACK_GAP, -LABEL_STACK_GAP);
  const stackNeed = Math.max(...[...labelsAt, ...(chosen === firstFit ? [] : labelsIn(firstFit))].map(stackOf));
  const busiest = Math.max(...order.map((column) => column.length));
  const barsNeed = (busiest - 1) * MIN_NODE_GAP + busiest;
  const automatic = (options as TargetSizeOptions)[TARGET_SIZE]?.fixed.height === false && panelTypeClass(options) === undefined;
  const wantPlotH = headerH + Math.max(stackNeed, barsNeed, automatic ? Math.round(CONTENT_BASE + size.width / 3) : 0);
  const hardPlotH = headerH + Math.max(barsNeed, lineH);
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
  const scene: SceneNode[] = [...frame.nodes];
  const marks: SankeyMarks = { nodes: [], links: [] };
  // An unset linkColor lets the first end the author coloured (fill, colorRole or highlight) colour the ribbon; else neutral.
  const linkPaint = (link: { source: number; target: number }): Paint => options.linkColor !== undefined ? paints[link[colourEnd]]!
    : authoredPaint(nodes[link.source]!) ?? authoredPaint(nodes[link.target]!) ?? { token: 'neutralMark' };
  // Thick ribbons first, so a thin one stays visible where they overlap.
  const drawOrder = links.map((_, i) => i).sort((a, b) => links[b]!.value - links[a]!.value || links[a]!.first - links[b]!.first);
  for (const i of drawOrder) {
    const link = links[i]!;
    // A waypoint is crossed level over the width of a bar.
    const pieces: RibbonPiece[] = layered.chains[i]!.map((s, k) => {
      const c = nodes[link.source]!.column + k;
      return { x0: columnX(c) + barW, x1: columnX(c + 1), sy: top + bands[s]!.sy, ty: top + bands[s]!.ty };
    });
    const nodeId = `mark:link:${link.key}`;
    const fill = linkPaint(link);
    const value = fmt(link.value);
    scene.push({
      t: 'path', id: nodeId, d: ribbonPath(pieces, link.value * scale, round2),
      // The Others fill is already a pale tint: translucent it would vanish.
      fill: isOthersFill(fill) ? fill : ribbonPaint(fill),
      owner: { segmentId: link.key }, part: 'sankeyLink',
      display: { value, shows: { value } },
    });
    const mid = pieces[Math.floor((pieces.length - 1) / 2)]!;
    const midY = pieces.length % 2 === 1 ? (mid.sy + mid.ty) / 2 : mid.ty;
    marks.links.push({ key: link.key, nodeId, at: { x: round2(pieces.length % 2 === 1 ? (mid.x0 + mid.x1) / 2 : mid.x1 + barW / 2), y: round2(midY + (link.value * scale) / 2) } });
  }
  const tags = realOrder.map((column, c) => column.map((node, k) => {
    const own = nodes[node]!;
    const y0 = top + boxes[node]!.y0;
    const y1 = top + boxes[node]!.y1;
    const rect: Rect = { x: round2(columnX(c)), y: round2(y0), w: barW, h: round2(Math.max(y1 - y0, 0.5)) };
    const nodeId = `mark:node:${own.key}`;
    const owner = { categoryId: own.key };
    const value = valueOf(own);
    const fill = paints[node]!, sep = othersSeparation(fill, theme);
    scene.push({
      t: 'rect', id: nodeId, rect, fill, ...(sep ? { stroke: sep.stroke, strokeWidth: sep.strokeWidth } : {}),
      ...(isOthersFill(fill) ? { separation: { fill, backing: { token: 'background' } as const } } : {}),
      owner, part: 'sankeyNode', display: { value: value.text, shows: value.shows },
    });
    occupied.claim(rect, 'mark', owner, 'sankeyNode');
    marks.nodes.push({ key: own.key, nodeId, rect });
    const left = c === 0 ? inGutter(0) : c === last && !inGutter(last);
    return { own, owner, value, y0, y1, ...labelsAt[c]![k]!, left, edge: columnX(c) + (left ? 0 : barW), outside: inGutter(c) };
  }));

  // ---- labels: spread per column in node order; what does not fit goes to the note ----
  // Drop the smallest nodes' labels until the column holds the rest.
  const shown = tags.map((column) => {
    let kept = column;
    for (const tag of [...column].sort((a, b) => a.own.value - b.own.value || b.own.first - a.own.first)) {
      if (stackOf(kept) <= height) break;
      kept = kept.filter((other) => other !== tag);
    }
    return kept;
  });
  const others: LabelRequest[] = headers.map(({ c, lines, w, align, x }) => ({
    id: `stage:${graph.columns[c]!.id}`, kind: 'axisTitle', owner: {}, text: lines.join(' '), lines, font: headerFont, priority: PRIORITY.reference, align,
    candidates: [{ slot: 'header', rect: { x, y: plot.y, w, h: lines.length * headerLineH }, penalty: 0, pad: 0 }],
  }));
  // A ribbon at least one line high prints its value at its arriving end, right aligned to the next bar, unless the node label there prints the same count.
  if ((options.linkValue ?? 'large') === 'large') {
    others.unshift(...links.flatMap((link, i): LabelRequest[] => {
      const h = measure('0', headerFont).height;
      const text = fmt(link.value);
      const w = textW(text, headerFont);
      const { column, value } = nodes[link.target]!;
      const x = columnX(column) - LABEL_GAP - w;
      // The only inflow of a node reads the node's own label, so printing it twice side by side adds nothing. A label that prints a share only does not carry the count.
      if (link.value * scale < h || (nodeValue !== 'share' && printsValue && text === fmt(value)) || x < columnX(column - 1) + barW + LABEL_GAP) return [];
      return [{
        id: `flow:${link.key}`, kind: 'tick', owner: { segmentId: link.key }, text, lines: [text], shows: { value: text }, font: headerFont,
        priority: PRIORITY.interior / 2 + link.value * scale / 100, align: 'end', quietWhenCrowded: true,
        candidates: [{ slot: 'inside', rect: { x, y: top + bands[layered.chains[i]!.at(-1)!]!.ty + (link.value * scale - h) / 2, w, h }, penalty: 0, pad: 0, needsBacking: true }],
      }];
    }));
  }
  const seat = (air: number) => {
    const centres = new Map<Id, number>();
    const requests = tags.flatMap((column, c) => {
      const kept = shown[c]!;
      const gap = Math.min(air, LABEL_STACK_GAP + Math.max(0, height - stackOf(kept) - 1) / Math.max(1, kept.length - 1));
      const { positions } = spread1DResult(kept.map(({ y0, y1, h }) => ({ desired: (y0 + y1) / 2, size: h })), [top, top + height], gap);
      return column.map((tag): LabelRequest => {
        const { own, owner, value, lines, w, h, left, edge, outside } = tag;
        const stage = own.stage === undefined ? undefined : graph.columns[own.column]!.label;
        const note = `${own.label}${stage === undefined ? '' : ` (${stage})`}${printsValue ? ` ${value.text}` : ''}`;
        const at = positions[kept.indexOf(tag)];
        if (at !== undefined) centres.set(own.key, at);
        return {
          id: `node:${own.key}`, kind: 'item', owner, ...(printsValue ? { shows: value.shows } : {}), font: nameFont, priority: PRIORITY.interior + round2(shareOf(own)), noteText: note, owed: true,
          ...(at === undefined ? { text: note, lines: [note], redundant: true, suppressedAs: 'density', candidates: [] } : {
            text: lines.join(' '), lines,
            candidates: [{ slot: outside ? 'outside' : 'inside', rect: { x: left ? edge - LABEL_GAP - w : edge + LABEL_GAP, y: at - h / 2, w, h }, penalty: 0, pad: 0, outsidePlot: outside, ...(outside ? {} : { needsBacking: true }) }],
          }),
        };
      });
    });
    const claims = createOccupiedIndex({ x: 0, y: 0, w: size.width, h: size.height });
    commitClaims(claims, occupied);
    return { centres, claims, solved: solveLabels([...requests, ...others], claims, labelCtx(theme, size, options, { measure, plot, labelPad: 2 })) };
  };
  const drawnOf = (seated: ReturnType<typeof seat>) => seated.solved.placed.filter((label) => !label.hidden).length;
  const airy = seat(LABEL_STACK_AIR);
  const close = airy.solved.placed.some((label) => label.hidden) ? seat(LABEL_STACK_GAP) : airy;
  const { solved, centres, claims } = drawnOf(close) > drawnOf(airy) ? close : airy;
  occupied = claims;
  warnings.push(...solved.warnings);
  const drawn = new Map<Id, (typeof tags)[number][number] & { rect: Rect }>();
  for (const label of solved.placed) {
    if (label.kind !== 'item' || label.hidden) continue;
    const tag = tags.flat().find(({ own }) => own.key === label.owner.categoryId)!;
    drawn.set(`label:${label.id}`, { ...tag, rect: label.rect });
    // A label the column spread off its node's height gets a leader from the bar; labelOffsets brings its own.
    const at = centres.get(tag.own.key)!;
    if (at >= tag.y0 - 1 && at <= tag.y1 + 1) continue;
    label.leader = { d: `M${round2(tag.edge)} ${round2(Math.min(Math.max(at, tag.y0), tag.y1))}L${round2(tag.left ? label.rect.x + label.rect.w + 2 : label.rect.x - 2)} ${round2(label.rect.y + label.rect.h / 2)}`, curved: false };
  }
  const labelNodes = labelsToNodes(theme, solved.placed, (label) => (label.kind === 'item' ? nameFont : headerFont)).flatMap((node): SceneNode[] => {
    if (node.t !== 'text') return [node];
    const tag = drawn.get(node.id);
    if (!tag) return [{ ...node, ink: { token: 'inkMuted' }, ...(node.part === 'axisTitle' ? { part: 'stageHeader', role: 'category' } : { halo: true, role: 'value' }) }];
    const { left, oneLine, lines, value, outside, rect } = tag;
    const seated: typeof node = { ...node, ...(outside ? {} : { halo: true }), x: left ? rect.x + rect.w : rect.x, align: left ? 'end' : 'start' };
    if (!printsValue) return [{ ...seated, role: 'category' }];
    if (oneLine) return [{ ...seated, runs: [{ text: `${tag.own.label} ` }, { text: value.text, weight: valueFont.weight }], role: composedTextRole(lines[0]!) }];
    // The name lines print no value: the shown texts stay on the value line.
    const { display: _shows, ...nameNode } = seated;
    const names = lines.length - 1;
    return [
      { ...nameNode, y: rect.y, lines: lines.slice(0, names), role: 'category' },
      { ...seated, id: `${node.id}:value`, y: rect.y + names * lineH, lines: [lines[names]!], font: valueFont, role: 'value' },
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
    shareOfSource: clean((link.value / nodes[link.source]!.out) * 100),
    shareOfTarget: clean((link.value / nodes[link.target]!.in) * 100),
  }));
  const minWidth = Math.ceil(size.width - plot.w + minPlotW);
  const geometry: Geometry<SankeyMarks, SankeyDerived> = {
    type: 'sankey', size,
    sizing: resolveSizing({ ...chartSizing('sankey'), compactFloor: undefined, minWidth: 0, minHeight: 0 }, size, {
      minWidth: chosen.fits ? 0 : minWidth,
      minHeight: Math.ceil(size.height - plot.h + hardPlotH),
    }),
    plot, scene, labels: solved.placed, axes: [], annotations: [], frame: frame.frame, marks,
    derived: {
      total: clean(graph.total),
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
