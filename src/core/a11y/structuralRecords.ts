import { chartString } from '../strings/a11y-structuralRecords';
import { chartString as ganttString } from '../strings/gantt';
import type { DimSwitchDerived } from '../charts/dimswitch/types';
import type { GridDerived } from '../charts/grid/layout';
import type { MetricStackData } from '../charts/grid/metricStack';
import { LABEL_ONLY_ROW, type LabelOnlyRowSource } from '../formatSpec';
import { AUTHORED_EXAMPLES, UNIT_STAND_INS } from '../formatPrecision';
import { calcPreservesScale, calcRowFormatReaches, columnOwnsFormat } from '../tableCalc';
import { isPercentUnit, isUnitText } from '../numberSets';
import type { BarTableData, BarTableDerived, BarTableMarks, BarTableOptions } from '../charts/bartable/types';
import type { GanttMarks } from '../charts/gantt/layout';
import type { GridMarks } from '../charts/grid/layout';
import { normalizeGridData } from '../charts/grid/normalize';
import type { StatusData, StatusMarks, StatusOptions } from '../charts/status/layout';
import type { Rect } from '../geometry';
import type { OwnerRef } from '../types/cell';
import type { GanttData, GanttItem } from '../types/data';
import type { DiagramData, DiagramMarks } from '../types/diagram';
import type { ResolvedCell, ResolvedColumn, ResolvedRow, TableData, TableDerived, TableRow, TableOptions } from '../types/table';
import { resolveChartRequest, type RequestOptions } from '../request';
import { derivedValue, makeRecord, numericValue, statedValue, targetId, textValue, type RecordContext } from './recordsShared';
import { DERIVED_PERCENT_FORMAT, displayedValueText } from './valueText';
import { parseFormatExample, specUnitKind } from '../formatSpec';
import { unscaledUnit } from './valueText';
import type { InteractionRecord, InteractionScope, InteractionValue } from './types';
import { withBlankCategoryLabelsOmitted } from '../blankLabels';

/**
 * The value a table cell's record carries. A row's own format beats the
 * column's where the renderer's does (specFor in table/resolve.ts): on a
 * calc row, and on a data row under a column with no format of its own (an
 * authored one, or a percent change or share, which prints in points). A
 * MoM line under a money column prints "−8.3%", so its record is a
 * percentage, not euros; a $1.2m row under an authored '+1.1%' column
 * prints the percent, and so does its record. A cell a row calc or a
 * computed column produced is derived, so the accessible table prints it at
 * display precision instead of every binary digit ("7,433.77", not
 * "7,433.76623376623").
 */
function tableValue(options: RecordContext['request']['options'], cell: ResolvedCell, column: ResolvedColumn, row: { format?: string; calc?: unknown; rollUp?: boolean } = {}, columnWins = false): InteractionValue {
  const kind = cell.kind === 'date' ? 'date' :
    cell.kind === 'value' || cell.kind === 'computed' ? 'number' : 'text';
  const rowFormat = columnWins ? undefined : row.format;
  const own = cell.format ?? rowFormat;
  const format = own ?? column.format;
  const unit = column.unitLabel && own === undefined ? column.unitLabel : undefined;
  const computed = cell.kind === 'computed' || (kind === 'number' && (row.calc !== undefined || row.rollUp === true));
  // A computed percentage (a share, a change in %) is a derived percentage:
  // the accessible table reads it as the hover card reads a share ("6.12%").
  const derivedPct = computed &&
    (unit === '%' || (format !== undefined && unit === undefined && specUnitKind(parseFormatExample(format)) === 'percent'));
  const value: InteractionValue = {
    // An open period has no value yet: unavailable, and it says why.
    kind, raw: cell.state === 'value' ? cell.raw : null, state: cell.state === 'open' ? 'unavailable' : cell.state,
    displayed: cell.displayed,
    // A cell that names its own format reads through it ("2.7 pp", not
    // "2.7 %"), and the unit the column hoists is not its unit.
    ...(derivedPct ? { format: DERIVED_PERCENT_FORMAT, unit: '%', derived: 'percent' as const } : {
      ...(format ? { format } : {}),
      ...(unit ? { unit } : {}),
      // The head's "M" or "$k" scales the printed figure; the raw value is in units. Resolve says whether
      // it does: a literal suffix ('1,234 EURk') prints the raw figure, so its unit stays whole.
      ...(unit && column.unitScaled && unscaledUnit(unit) !== unit ? { scaledUnit: true as const } : {}),
      ...(computed ? { derived: 'number' as const } : {}),
    }),
    ...(cell.state === 'open' ? { reason: chartString(options, 'openPeriod') } : cell.state === 'missing' ? { reason: 'No observation' } : {}),
  };
  return cell.state === 'nm' || cell.state === 'na' || cell.state === 'suppressed' ? statedValue(value, cell.state, options) : value;
}

interface TableRecordCell {
  row: TableDerived['table']['rows'][number];
  column: ResolvedColumn;
  cell: ResolvedCell;
  value: InteractionValue;
}

function suppressedTableCells(data: TableData): Set<string> {
  const withheld = new Set<string>();
  const visit = (row: TableRow): void => {
    for (const [column, cell] of Object.entries(row.cells ?? {})) {
      if (typeof cell === 'object' && cell?.state === 'suppressed') withheld.add(JSON.stringify([row.id, column]));
    }
    row.children?.forEach(visit);
  };
  data.rows.forEach(visit);
  return withheld;
}

/** Each authored row's own format, calc and cells, by id, nested rows included. */
function authoredRowSpecs(data: TableData): Map<string, { format?: string; calc?: unknown; cells?: TableRow['cells']; labelOnly?: true }> {
  const specs = new Map<string, { format?: string; calc?: unknown; cells?: TableRow['cells']; labelOnly?: true }>();
  const visit = (row: TableRow): void => {
    specs.set(row.id, { ...(row.format === undefined ? {} : { format: row.format }), ...(row.calc === undefined ? {} : { calc: row.calc }), ...((row as LabelOnlyRowSource)[LABEL_ONLY_ROW] ? { labelOnly: true as const } : {}), cells: row.cells });
    row.children?.forEach(visit);
  };
  data.rows.forEach(visit);
  return specs;
}

/**
 * A sparkline cell holds no value of its own: it reads as the first and last
 * value of the columns it draws ("$40k → $60k"), and as missing where none of
 * them is observed.
 */
function readSparklines(cells: TableRecordCell[], locale?: string): TableRecordCell[] {
  return cells.map(entry => {
    const { row, column: { encoding } } = entry;
    if (encoding?.type !== 'sparkline') return entry;
    const drawn = row.role === 'section' ? []
      : encoding.sourceColumns.flatMap(id => cells.find(cell => cell.column.id === id && cell.value.state === 'value') ?? []);
    const ends = drawn.length > 1 ? [drawn[0]!, drawn.at(-1)!] : drawn;
    return { ...entry, value: textValue(ends.map(cell => displayedValueText(cell.value, locale)).join(' → ') || null) };
  });
}

function tableRecordCells(table: TableDerived['table'], data: TableData, options: TableOptions = {}): TableRecordCell[] {
  const withheld = suppressedTableCells(data);
  const rowSpecs = authoredRowSpecs(data);
  const authoredFormat = new Set(data.columns.filter(columnOwnsFormat).map((column) => column.id));
  // A currency sign or code (no unit text, no percent) as the chart's unit, with no chart format.
  const currency = options.unit !== undefined && options.format === undefined && !isUnitText(options.unit) && !isPercentUnit(options.unit);
  return table.rows.flatMap(row => rowSpecs.get(row.id)?.labelOnly ? [] : readSparklines(table.columns.flatMap(column => {
    const resolved = row.cells[column.id];
    // The resolved cell already prints the theme's glyph; a record
    // keeps it, so records, hover and CSV say what the table shows.
    const cell = resolved && withheld.has(JSON.stringify([row.id, column.id]))
      ? { ...resolved, raw: null, state: 'suppressed' as const, displayed: resolved.state === 'suppressed' ? resolved.displayed : '—*', note: undefined, href: undefined }
      : resolved;
    if (!cell || column.kind === 'rowLabel') return [];
    // A parent's cell it does not author is the sum of its children: derived too.
    const spec = rowSpecs.get(row.id);
    const rollUp = row.hasChildren && spec?.cells?.[column.id] === undefined;
    const sourceColumn = data.columns.find(item => item.id === column.id);
    const columnWins = spec?.calc === undefined ? authoredFormat.has(column.id) : sourceColumn !== undefined && !calcRowFormatReaches(sourceColumn);
    const value = tableValue(options, cell, column, { ...spec, rollUp }, columnWins);
    if (currency && !cell.format && !spec?.format && !authoredFormat.has(column.id) && typeof value.raw === 'number' && value.derived !== 'percent'
      && (sourceColumn?.kind === 'value' || (sourceColumn?.kind === 'computed' && calcPreservesScale(sourceColumn.calc)))) {
      // A default column prints the chart's currency in no cell; the record names it, with the scale the head hoists.
      value.unit = [options.unit, value.scaledUnit ? value.unit : undefined].filter(Boolean).join(' ');
    }
    return [{ row, column, cell, value }];
  }), options.locale?.language));
}

/** The value band a table cell fell in (`TableCellObject.bands`), as a hover and accessible field. Only a named band says anything. */
function bandFields(options: RecordContext['request']['options'], cell: ResolvedCell): InteractionRecord['fields'] {
  return cell.band?.label === undefined || cell.state !== 'value' ? [] : [{ key: 'band', label: chartString(options, 'band'), value: textValue(cell.band.label) }];
}

/** The heads of the table's rows and columns: a label that two of them share, or that is blank, leads with what the reader sees above it. */
function tableNames({ rows, columns, columnGroups }: Omit<TableDerived['table'], 'provenance'>, options: RecordContext['request']['options']): (row: ResolvedRow, column: ResolvedColumn) => InteractionRecord['names'] {
  const above = new Map(columnGroups.flatMap(group => group.columnIds.map(id => [id, group.label])));
  const repeated = (items: readonly { label: string }[]) => {
    const labels = items.map(item => item.label);
    return new Set(['', ...labels.filter((label, i) => labels.indexOf(label) < i)]);
  };
  const manyRows = repeated(rows), manyColumns = repeated(columns);
  const byId = new Map(rows.map(row => [row.id, row]));
  const nameOf = (row: ResolvedRow): string => {
    const parent = byId.get(row.parentId!);
    const label = row.label || (row.inlineGroup === 'change' ? chartString(options, 'change') : row.id);
    return manyRows.has(row.label) && parent ? `${nameOf(parent)} / ${label}` : label;
  };
  const names = new Map(rows.map(row => [row, nameOf(row)]));
  return (row, column) => ({ column: names.get(row), row: manyColumns.has(column.label)
    ? [above.get(column.id), column.label].filter(Boolean).join(' / ') || column.id : column.label });
}

/** Typed table records for HTML preparation, without SVG geometry or artifact claims. */
export function preparedTableRecords(
  table: TableDerived['table'], data: TableData, scope: InteractionScope, options: TableOptions = {},
): InteractionRecord[] {
  const names = tableNames(table, options);
  return tableRecordCells(table, data, options).map(({ row, column, cell, value }) => {
    const owner = { rowId: row.id, colId: column.id };
    const target = { ...scope, owner };
    return {
      id: targetId(target), target, value,
      label: `${row.label} / ${column.label}`, names: names(row, column),
      ...(cell.scenario ? { scenario: cell.scenario } : {}),
      fields: bandFields(options, cell), comparisons: [], annotations: [], claimIds: [], nodeIds: [],
    };
  });
}

function tableRecords(ctx: RecordContext): InteractionRecord[] {
  const { table } = ctx.geometry.derived as unknown as TableDerived;
  const names = tableNames(table, ctx.request.options);
  return tableRecordCells(table, ctx.request.data as TableData, ctx.request.options as TableOptions).map(({ row, column, cell, value }) =>
    makeRecord(ctx, { rowId: row.id, colId: column.id }, value, {
      label: `${row.label} / ${column.label}`, names: names(row, column),
      ...(cell.scenario ? { scenario: cell.scenario } : {}),
      fields: bandFields(ctx.request.options, cell),
      // Withheld cells must not disclose operands or authored notes.
      ...(cell.state === 'suppressed' ? { annotations: [], claimIds: [] } : {}),
    }));
}

function statusRecords(ctx: RecordContext): InteractionRecord[] {
  const data = ctx.request.data as StatusData;
  const options = ctx.request.options as StatusOptions;
  const marks = ctx.geometry.marks as unknown as StatusMarks;
  return marks.cells.map(mark => {
    const state = options.states.find(item => item.id === mark.state);
    const row = data.rows.find(item => item.id === mark.row);
    const col = data.columns.find(item => item.id === mark.col);
    const colName = options.columnOverrides?.[mark.col]?.label ?? col?.label ?? mark.col;
    return makeRecord(ctx, { seriesId: mark.row, categoryId: mark.col },
      { ...textValue(mark.sourceState ?? (mark.missing ? null : mark.state)), ...(state && { displayed: state.label }) }, {
        label: `${row?.label ?? mark.row} / ${colName}`, names: { row: colName, column: row?.label ?? mark.row },
        fields: state ? [{ key: 'stateLabel', label: chartString(ctx.request.options, 'state'), value: textValue(state.label), card: false }] : [],
        nodeIds: [mark.nodeId], anchor: mark.rect,
      });
  });
}

/** The Total row's category id in bar table records; the table draws that row without one. The bar table schema refuses it as a row id. */
const BARTABLE_TOTAL_ROW = '__total';

/**
 * One record per drawn segment and per printed number (a column cell, a
 * bar's end label, a Total cell), in reading order: row by row, left to
 * right, the Total row last. A record carries the format the table printed
 * with and the printed text; an end or Total that prints an authored range
 * reads as that range, with its low and high ends as fields. On a range bar
 * the segments read as drawn: their parts of the low end.
 */
function bartableRecords(ctx: RecordContext): InteractionRecord[] {
  const data = ctx.request.data as BarTableData;
  const marks = ctx.geometry.marks as unknown as BarTableMarks;
  const options = ctx.request.options as BarTableOptions;
  const overrides = options.columnOverrides;
  const tracks: { id: string; name: string; unit?: string; format?: string; computed?: true }[] = [
    ...(data.columns ?? []).map(column => ({ id: column.id, name: overrides?.[column.id]?.label ?? column.label ?? column.id, format: column.format })),
    ...data.panels.flatMap(panel => [
      { id: panel.id, name: overrides?.[panel.id]?.label ?? panel.label ?? panel.id, unit: panel.unit, format: panel.format ?? options.format },
      // Under cascade: the computed share column of each panel.
      ...(options.variant === 'cascade' ? [{ id: `share:${panel.id}`, name: `${overrides?.[panel.id]?.label ?? panel.label ?? panel.id} share`, unit: '%', computed: true as const }] : []),
    ]),
    ...(options.variant === 'cascade' && options.cascade?.growth
      ? [{ id: 'growth', name: options.cascade.growth.label ?? (options.cascade.growth.measure === 'cagr' ? 'CAGR' : 'Share change'), unit: options.cascade.growth.measure === 'cagr' ? '%' : 'pp', computed: true as const }]
      : []),
  ];
  const derived = ctx.geometry.derived as unknown as BarTableDerived;
  // The order the table draws: residual rows pinned last.
  const rows = [...derived.rowOrder.map(id => data.categories.find(row => row.id === id)!).map(row => ({ id: row.id, label: row.label ?? row.id })),
    { id: BARTABLE_TOTAL_ROW, label: options.strings?.total ?? 'Total' }];
  const number = (raw: number | null, text: string, track: typeof tracks[number]): InteractionValue => {
    const value = track.computed ? derivedValue(raw, track.unit, track.format) : numericValue(raw, track.unit, track.format);
    return raw === null ? value : { ...value, displayed: text };
  };
  const perRow = rows.flatMap(row => tracks.flatMap(track => {
    const at = (seriesLabel: string, owner: OwnerRef, value: InteractionValue, anchor: Rect, fields: InteractionRecord['fields'] = []) =>
      makeRecord(ctx, owner, value, { label: `${row.label} / ${seriesLabel}`, categoryLabel: row.label, seriesLabel, anchor, fields });
    const segments = marks.segments.filter(mark => mark.rowId === row.id && mark.panelId === track.id).map(mark => at(
      `${track.name} / ${data.series.find(s => s.id === mark.seriesId)?.label ?? mark.seriesId}`,
      { categoryId: row.id, seriesId: mark.seriesId, colId: track.id }, number(mark.value, mark.text, track), mark.rect));
    const cells = marks.cells.filter(mark => !mark.combined && (mark.rowId ?? BARTABLE_TOTAL_ROW) === row.id && mark.colId === track.id).map(mark => {
      const owner = { categoryId: row.id, colId: track.id };
      if (mark.value === null && mark.kind === 'total') return at(track.name, owner, { ...number(null, mark.text, track), reason: chartString(ctx.request.options, 'rowMissing') }, mark.rect);
      // The total row sums its categories: a computed figure.
      if (!mark.range) return at(track.name, owner, number(mark.value, mark.text, mark.kind === 'total' ? { ...track, computed: true } : track), mark.rect);
      const range: InteractionValue = { kind: 'text', raw: mark.text, state: 'value', ...(track.unit === undefined ? {} : { unit: track.unit }) };
      return at(track.name, owner, range, mark.rect, [
        { key: 'low', label: chartString(ctx.request.options, 'low'), value: numericValue(mark.range.low, track.unit, track.format) },
        { key: 'high', label: chartString(ctx.request.options, 'high'), value: numericValue(mark.range.high, track.unit, track.format) },
      ]);
    });
    return [...segments, ...cells];
  }));
  // The bracket's share is the named rows together: a record of its own, after the Total row.
  const together = derived.combinedLabel ?? '';
  const combined = marks.cells.filter(mark => mark.combined).flatMap(mark => {
    const track = tracks.find(item => item.id === mark.colId);
    return track ? [makeRecord(ctx, { segmentId: 'combined', colId: track.id }, number(mark.value, mark.text, track), {
      label: `${together} / ${track.name}`, categoryLabel: together, seriesLabel: track.name, anchor: mark.rect,
    })] : [];
  });
  return [...perRow, ...combined];
}

function ganttItemRecord(ctx: RecordContext, rowId: string, rowLabel: string, item: GanttItem): InteractionRecord {
  const marks = ctx.geometry.marks as unknown as GanttMarks;
  const mark = marks.rows.find(row => row.id === rowId)?.itemNodes.find(node => node.id === item.id);
  const start: InteractionValue = mark ? textValue(mark.start, 'date') : item.anchor
    ? { kind: 'date', raw: null, state: 'unavailable', reason: chartString(ctx.request.options, 'anchoredDateUnavailable') }
    : textValue(item.start, 'date');
  // An unnamed item reads as the row and what the mark is, in the key's words ("Overall span"), never its id or kind code.
  const what = item.label ?? item.colorLabel ?? ganttString(ctx.request.options,
    item.kind === 'bracket' ? 'overallSpan' : item.kind === 'milestone' ? 'milestone' : 'task');
  return makeRecord(ctx, { categoryId: rowId, segmentId: item.id }, textValue(what), {
    label: item.label ? `${rowLabel} / ${item.label}` : rowLabel, names: { row: rowLabel, column: what },
    fields: [{ key: 'start', label: chartString(ctx.request.options, 'start'), value: start },
      ...(mark || item.end ? [{ key: 'end', label: chartString(ctx.request.options, 'end'), value: textValue(mark?.end ?? item.end, 'date') }] : [])],
    ...(mark ? { nodeIds: [mark.nodeId], anchor: mark.rect } : {}),
  });
}

function ganttRecords(ctx: RecordContext): InteractionRecord[] {
  const data = ctx.request.data as GanttData;
  return data.rows.flatMap(row => {
    // The record names the row as drawn: its name and, collapsed as the chart prints it, its sublabel.
    const sublabel = row.sublabel?.trim().split(/\s+/).join(' ');
    const name = sublabel ? `${row.label}, ${sublabel}` : row.label;
    return row.kind === 'cadence'
      ? row.events.map(event => makeRecord(ctx, { categoryId: row.id, segmentId: event.id }, textValue(event.date, 'date'), { label: name, names: { row: name, column: ganttString(ctx.request.options, 'recurringEvent') } }))
      : row.items.map(item => ganttItemRecord(ctx, row.id, name, item));
  });
}

/**
 * A diagram node prints its name, and its edges draw what they connect, so
 * neither opens a hover card or draws an outline: the card
 * only repeated the label. A node's card shows what its box does not print,
 * a description or caption the layout hid or cut, and nothing else. The
 * data table keeps every node with all its text.
 */
function diagramRecords(ctx: RecordContext): InteractionRecord[] {
  const data = ctx.request.data as DiagramData;
  const marks = ctx.geometry.marks as unknown as DiagramMarks;
  const nodeName = (id: string) => data.nodes.find(node => node.id === id)?.label ?? id;
  const unprinted = (labelId: string) => {
    const label = ctx.geometry.labels.find(item => item.id === labelId);
    return !label || label.hidden !== undefined || label.title !== undefined;
  };
  const nodes = marks.nodes.map(mark => {
    const node = data.nodes.find(item => item.id === mark.id)!;
    const fields = [
      ...(node.secondaryLabel ? [{ key: 'secondaryLabel', label: chartString(ctx.request.options, 'description'), value: textValue(node.secondaryLabel), labelId: `secondary-label:${node.id}` }] : []),
      ...(node.caption ? [{ key: 'caption', label: chartString(ctx.request.options, 'caption'), value: textValue(node.caption), labelId: `caption-label:${node.id}` }] : []),
    ];
    return makeRecord(ctx, { pointId: mark.id }, textValue(node.label), {
      label: node.label, nodeIds: mark.sceneNodeIds, anchor: mark.rect,
      fields: fields.map(({ key, label, value }) => ({ key, label, value })),
      cardFields: fields.filter(field => !(field.key === 'secondaryLabel' && mark.secondaryPrinted) && unprinted(field.labelId)).map(field => field.key),
    });
  });
  const edges = marks.edges.map(mark => {
    const edge = data.edges?.find(item => item.id === mark.id);
    return makeRecord(ctx, { segmentId: mark.id }, textValue(edge?.label), {
      label: edge?.label ?? `${mark.source.nodeId} / ${mark.target.nodeId}`,
      names: { row: `${nodeName(mark.source.nodeId)} → ${nodeName(mark.target.nodeId)}` },
      nodeIds: mark.sceneNodeIds, anchor: mark.route.bounds,
      fields: [{ key: 'source', label: chartString(ctx.request.options, 'recordSource'), value: textValue(mark.source.nodeId) },
        { key: 'target', label: chartString(ctx.request.options, 'recordTarget'), value: textValue(mark.target.nodeId) }],
      cardFields: [],
    });
  });
  return [...nodes, ...edges];
}

function gridRecords(ctx: RecordContext, childRecords?: (ctx: RecordContext) => InteractionRecord[]): InteractionRecord[] {
  const stack = (ctx.geometry.derived as GridDerived).metricStack;
  if (stack) {
    const data = ctx.request.data as MetricStackData;
    return stack.panels.flatMap((panel, pi) => {
      const source = data.panels.find(p => p.id === panel.id)!;
      const readout = stack.readouts[pi]!;
      const running = 'partial' in readout.categoryIds ? readout.categoryIds.partial[0] : undefined;
      return panel.values.map((raw, i) => {
        const category = data.categories[i]!;
        const name = category.label || category.id;
        const target = { ...ctx.scope, panel: panel.id, owner: { seriesId: panel.id, categoryId: category.id } };
        const partial = category.id === running ? readout.partial : undefined;
        const hidden = !partial && panel.displayed[i] === 'Not shown';
        const state = partial?.wording ?? (panel.states[i] === 'mature' ? '' : panel.states[i]!);
        const value = hidden ? numericValue(null, source.unit) : derivedValue(raw, source.unit);
        return {
          id: targetId(target), target, label: `${source.title} / ${name}`, seriesLabel: source.title, categoryLabel: name, names: { panel: source.title },
          // Every stack figure is an expression over the measures: computed, so it reads without float residue.
          value: { ...value, displayed: panel.displayed[i],
            ...(hidden ? { state: 'unavailable' as const, reason: chartString(ctx.request.options, 'maturingHidden') } : {}),
            ...(partial && raw === null ? { reason: partial.valueText } : {}) },
          fields: state ? [{ key: 'state', label: chartString(ctx.request.options, 'categoryState'), value: { kind: 'text' as const, state: 'value' as const, raw: state } }] : [],
          comparisons: [], annotations: [], claimIds: [], nodeIds: panel.nodeIds[i]!,
        };
      });
    });
  }
  const marks = ctx.geometry.marks as unknown as GridMarks;
  const inputs = normalizeGridData(ctx.request.data).panels;
  return marks.panels.flatMap(panel => {
    const prepared = panel.chart;
    const input = inputs.find(candidate => candidate.id === panel.id);
    if (!prepared || !input || !childRecords) return [];
    const prefix = `${panel.id}/`;
    const scope = { chart: ctx.scope.chart, panel: ctx.scope.panel ? `${ctx.scope.panel}/${panel.id}` : panel.id };
    // The panel reads its formats as the grid's layout did: under the grid's answer of which formats the author wrote.
    const formats = ctx.request.options as { [UNIT_STAND_INS]?: ReadonlySet<string>; [AUTHORED_EXAMPLES]?: ReadonlySet<string> };
    const options = { ...prepared.options as RequestOptions, [UNIT_STAND_INS]: formats[UNIT_STAND_INS], [AUTHORED_EXAMPLES]: formats[AUTHORED_EXAMPLES] };
    const request = resolveChartRequest({ type: panel.type, data: input.data, options, fontMetrics: ctx.request.fontMetrics });
    const records = childRecords({ request: { ...request, data: withBlankCategoryLabelsOmitted(request.data) }, geometry: prepared.geometry, scope, claims: [] });
    // The heading the grid drew over the panel, which can be one it composed.
    const heading = ctx.geometry.scene.find(node => node.id === panel.titleNodeId);
    const title = heading?.t === 'text' ? heading.title ?? heading.lines.join(' ') : [input.title, input.options?.title].find(text => typeof text === 'string') as string | undefined ?? panel.id;
    return records.map(record => {
      const nodeIds = record.nodeIds.map(id => prefix + id);
      return { ...record, nodeIds, names: { panel: title, ...record.names },
        // A claim the child record names itself (a histogram bin) stays, also when no node of the record draws it.
        claimIds: record.value.state === 'suppressed' ? [] : [...new Set([
          ...ctx.claims.filter(claim => claim.nodeId && nodeIds.includes(claim.nodeId)).map(claim => claim.id),
          ...record.claimIds.map(id => prefix + id).filter(id => ctx.claims.some(claim => claim.id === id))])],
        annotations: record.annotations.map(annotation => ({ ...annotation, id: prefix + annotation.id })),
        ...(record.anchor ? { anchor: { ...record.anchor, x: record.anchor.x + prepared.offset.x, y: record.anchor.y + prepared.offset.y } } : {}),
      };
    });
  });
}

export function structuralRecords(
  ctx: RecordContext, recordsForChild?: (ctx: RecordContext) => InteractionRecord[],
): InteractionRecord[] | undefined {
  switch (ctx.request.type) {
    case 'dimswitch': {
      const compiled=(ctx.geometry.derived as unknown as DimSwitchDerived).compiled;
      // Every dimswitch figure is an aggregate the engine computed (sums, ratios, changes): derived, so it reads without float residue.
      return tableRecords({...ctx,request:{...ctx.request,data:compiled.data,options:compiled.options}})
        .map(record => record.value.kind === 'number' && record.value.derived === undefined ? { ...record, value: { ...record.value, derived: 'number' as const } } : record);
    }
    case 'table': return tableRecords(ctx);
    case 'status': return statusRecords(ctx);
    case 'bartable': return bartableRecords(ctx);
    case 'gantt': return ganttRecords(ctx);
    case 'diagram': return diagramRecords(ctx);
    case 'grid': return gridRecords(ctx, recordsForChild);
    default: return undefined;
  }
}
