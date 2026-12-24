import { expect, it } from 'vitest';
import '../src/core/charts';
import { layoutResolvedRequest, resolveChartRequest } from '../src/core/request';
import { renderSvg } from '../src/core/svg/renderSvg';
import { requireGeometry } from '../src/core/sizing';
import { specFromRows } from '../src/rows';
import type { SankeyData, SankeyDerived } from '../src/core/charts/sankey/types';

const draw = (data: SankeyData, options: Record<string, unknown> = {}) => {
  const request = resolveChartRequest({ type: 'sankey', data, options: { title: 'Flows', size: { width: 640, height: 400 }, ...options } });
  const geometry = requireGeometry(layoutResolvedRequest(request));
  return { svg: renderSvg(geometry, request.theme), labels: geometry.labels, derived: geometry.derived as unknown as SankeyDerived };
};

// Nodes listed in an order whose links all cross: the 'flow' order must remove the crossings, and the same input must draw the same bytes.
it('orders nodes to remove crossings and draws identical input to identical SVG', () => {
  const data: SankeyData = {
    links: [{ source: 'a', target: 'z', value: 50 }, { source: 'b', target: 'y', value: 40 }, { source: 'c', target: 'x', value: 30 }],
    nodes: ['a', 'b', 'c', 'x', 'y', 'z'].map((id) => ({ id })),
  };
  const flow = draw(data);
  expect(flow.derived.crossings).toBe(0);
  expect(draw(data, { order: 'data' }).derived.crossings).toBeGreaterThan(0);
  expect(draw(structuredClone(data)).svg).toBe(flow.svg);
});

// Folding small nodes into Other must keep every column's total and keep each folded node and value readable.
it('keeps column totals when small nodes fold into Other', () => {
  const links = [
    { source: 'big', target: 'mid', value: 900 }, { source: 'tiny1', target: 'mid', value: 5 }, { source: 'tiny2', target: 'end2', value: 7 },
    { source: 'mid', target: 'end1', value: 600 }, { source: 'mid', target: 'end2', value: 300 },
  ];
  const kept = draw({ links }, { other: false }).derived;
  const folded = draw({ links }).derived;
  expect(folded.stages.map((stage) => stage.total)).toEqual(kept.stages.map((stage) => stage.total));
  const other = folded.nodes.find((node) => node.members);
  expect(other?.members).toEqual([{ id: 'tiny1', label: 'tiny1', value: 5 }, { id: 'tiny2', label: 'tiny2', value: 7 }]);
  expect(other?.value).toBe(12);
});

// A small node the author highlights vanished into Others, and the chart highlighted nothing.
it('keeps a highlighted small node out of Other', () => {
  const links = [{ source: 'big', target: 'end', value: 900 }, ...['tiny1', 'tiny2', 'tiny3'].map((source) => ({ source, target: 'end', value: 5 }))];
  const { nodes } = draw({ links }, { highlight: ['tiny1'] }).derived;
  expect(nodes.find((node) => node.id === 'tiny1')?.value).toBe(5);
  expect(nodes.find((node) => node.members)?.members?.map((member) => member.id)).toEqual(['tiny2', 'tiny3']);
});

// SQL keys are often integers: the rows helper must turn them into node and stage ids, not leave them for the schema to refuse.
it('maps rows with integer keys and stages to stage-qualified links', () => {
  const { spec } = specFromRows({ type: 'sankey' }, {
    rows: [{ m: 202601, n: 202602, a: 1, b: 2, v: 10 }, { m: 202601, n: 202602, a: 1, b: 1, v: 30 }],
    columns: { source: 'a', target: 'b', value: 'v', sourceStage: 'm', targetStage: 'n' },
  });
  expect(spec.data.links).toEqual([
    { source: '1', target: '2', value: 10, sourceStage: '202601', targetStage: '202602' },
    { source: '1', target: '1', value: 30, sourceStage: '202601', targetStage: '202602' },
  ]);
  expect(draw(spec.data as unknown as SankeyData).derived.nodes.map((node) => node.key)).toEqual(['202601:1', '202602:1', '202602:2']);
});

// A percent format belongs to the shares, so cards must not print flows as percents; tiny flows must not round to 0.
it('keeps flow values in cards under a share format, and tiny flows nonzero', async () => {
  const { interactionRecords } = await import('../src/core/a11y/records');
  const request = resolveChartRequest({ type: 'sankey', data: { links: [{ source: 'a', target: 'b', value: 400 }, { source: 'a', target: 'c', value: 600 }] },
    options: { nodeValue: 'value-share', format: '0.0%', unit: 'customers', size: { width: 640, height: 400 } } });
  const records = interactionRecords({ request, geometry: requireGeometry(layoutResolvedRequest(request)), scope: request.scope, claims: [] });
  const node = records.find((record) => record.label === 'b')!;
  expect(node.value).toMatchObject({ raw: 400, unit: 'customers' });
  expect(node.value.format).toBeUndefined();
  expect(draw({ links: [{ source: 'a', target: 'b', value: 0.0000004 }] }).derived.links[0]!.value).toBe(0.0000004);
  expect(() => specFromRows({ type: 'sankey' }, { rows: [{ s: 'a', t: 'b', v: 0.25 }], columns: { source: 's', target: 't', value: 'v', valueKind: 'fraction' } })).toThrow(/valueKind must be number/);
});

// wide gutters left no room between the columns, so the flow ran backward without a refusal.
it('refuses with the width it needs instead of drawing a flow backward', () => {
  const request = resolveChartRequest({ type: 'sankey', data: { links: [{ source: 'a', target: 'b', value: 123456789012345 }] },
    options: { format: '0,000', size: { width: 280, height: 320 } } });
  expect(JSON.stringify(layoutResolvedRequest(request))).toMatch(/size-below-floor/);
});

// A ribbon carries its flow value: drawn at the ribbon alpha, a pale node colour left it under the light-page mark floor (1.4:1).
it('draws every ribbon on a light page at or above the mark floor', async () => {
  const { paintColor } = await import('../src/core/theme');
  const { compositeColor, contrastRatio, mixColors } = await import('../src/core/color');
  const request = resolveChartRequest({ type: 'sankey', data: {
    nodes: [{ id: 'a', fill: '#8FD3F7' }, { id: 'b' }, { id: 'c' }],
    links: [{ source: 'a', target: 'b', value: 60 }, { source: 'a', target: 'c', value: 40 }],
  }, options: { title: 'Flows', size: { width: 640, height: 400 } } });
  const geometry = requireGeometry(layoutResolvedRequest(request));
  const page = request.theme.color.background;
  const ribbons = geometry.scene.filter((node) => node.part === 'sankeyLink');
  expect(ribbons).toHaveLength(2);
  for (const node of ribbons) {
    if (node.t !== 'path' || !node.fill) throw new Error('ribbon without fill');
    const drawn = mixColors(compositeColor(paintColor(request.theme, node.fill), page), page, node.opacity ?? 1);
    expect(contrastRatio(drawn, page)).toBeGreaterThanOrEqual(1.4);
  }
});

// A source node in a later stage still counts: the total is what flows in from outside, not the first column's sum.
it('totals every source node, also one in a later column', () => {
  const links = [
    { source: 'a', target: 'b', value: 10, sourceStage: 's1', targetStage: 's2' },
    { source: 'n', target: 'c', value: 90, sourceStage: 's2', targetStage: 's3' },
    { source: 'b', target: 'c', value: 10, sourceStage: 's2', targetStage: 's3' },
  ];
  const request = resolveChartRequest({ type: 'sankey', data: { links }, options: { title: 'Flows', size: { width: 640, height: 400 } } });
  const geometry = requireGeometry(layoutResolvedRequest(request));
  expect((geometry.derived as unknown as SankeyDerived).total).toBe(100);
});

// A folded Other node that is part source and part target must not change the total: 1 + 100 + 1 flow in from outside.
it('keeps the total when a source folds into an Other node that has inflow', () => {
  const st = (source: string, target: string, value: number, s: string, t: string) => ({ source, target, value, sourceStage: s, targetStage: t });
  const links = [st('a', 'b', 1, 's1', 's2'), st('b', 'c', 1, 's2', 's3'), st('n', 'c', 100, 's2', 's3'), st('m', 'c', 1, 's2', 's3')];
  for (const options of [{}, { other: { share: 0.1 } }]) {
    const request = resolveChartRequest({ type: 'sankey', data: { links }, options: { title: 'Flows', size: { width: 640, height: 400 }, ...options } });
    const geometry = requireGeometry(layoutResolvedRequest(request));
    expect((geometry.derived as unknown as SankeyDerived).total).toBe(102);
  }
});

// The segment-migration example let customers appear and vanish between months: a middle node drew the larger of its inflow and outflow.
it('segment-migration fixture balances inflow and outflow at every middle node', async () => {
  const { getFixtures } = await import('../src/fixtures');
  const fixture = getFixtures('sankey').find((item) => item.id === 'segment-migration')!;
  const { derived } = draw(fixture.data as SankeyData);
  const middle = derived.nodes.filter((node) => node.column > 0 && node.column < derived.stages.length - 1);
  expect(middle.length).toBeGreaterThan(0);
  for (const node of middle) expect([node.key, node.out]).toEqual([node.key, node.in]);
});

// Without a colour option every ribbon drew a palette step, so eight colours sat on one page and none meant anything.
it('draws neutral by default, accents a highlighted node and its ribbons, and keeps the palette for an explicit linkColor', () => {
  const data: SankeyData = {
    links: [
      { source: 'a', target: 'm', value: 30 }, { source: 'b', target: 'm', value: 20 },
      { source: 'm', target: 'won', value: 15 }, { source: 'm', target: 'lost', value: 35 },
    ],
  };
  const fills = (options: Record<string, unknown>) => {
    const request = resolveChartRequest({ type: 'sankey', data, options: { title: 'Flows', size: { width: 640, height: 400 }, ...options } });
    const geometry = requireGeometry(layoutResolvedRequest(request));
    const part = (name: string) => geometry.scene.filter((node) => node.part === name).map((node) => JSON.stringify((node as { fill?: unknown }).fill));
    return { nodes: part('sankeyNode'), links: part('sankeyLink'), warnings: geometry.warnings.map((w) => w.code) };
  };
  const plain = fills({});
  expect(new Set(plain.nodes).size).toBe(1);
  expect(new Set(plain.links).size).toBe(1);
  const accent = fills({ highlight: 'won' });
  expect(new Set(accent.nodes).size).toBe(2);
  expect(new Set(accent.links).size).toBe(2);
  expect(accent.warnings).not.toContain('highlight-unknown-id');
  expect(fills({ highlight: 'nope' }).warnings).toContain('highlight-unknown-id');
  expect(new Set(fills({ linkColor: 'source' }).links).size).toBeGreaterThan(2);
  expect(new Set(fills({ linkColor: 'target', highlight: 'won' }).nodes).size).toBe(2);
});

// A sankey page printed node totals only, so a reader could not read which ribbon is the biggest; thin ribbons stay unlabelled, the only inflow of a node repeats the node label so it stays unlabelled, and linkValue 'none' brings the old look.
it('prints the value of ribbons at least one line high at their arriving end', () => {
  const links = [{ source: 'a', target: 'c', value: 300 }, { source: 'b', target: 'c', value: 100 }, { source: 'a', target: 'd', value: 2 }, { source: 'c', target: 'e', value: 400 }];
  const printed = (options: Record<string, unknown> = {}) => {
    const request = resolveChartRequest({ type: 'sankey', data: { links }, options: { title: 'Flows', other: false, size: { width: 640, height: 400 }, ...options } });
    return requireGeometry(layoutResolvedRequest(request)).scene.filter((node) => node.t === 'text' && node.id.startsWith('label:flow:'));
  };
  expect(printed().length).toBe(2);
  expect(printed({ linkValue: 'none' })).toHaveLength(0);
});

// With nodeValue 'share' the node label prints a percentage, so a ribbon equal to its node's total must still print its count; otherwise the count appears nowhere.
it('prints the count of a single-inflow ribbon when node labels print shares', () => {
  const links = [{ source: 'a', target: 'b', value: 300 }, { source: 'a', target: 'c', value: 100 }];
  const request = resolveChartRequest({ type: 'sankey', data: { links }, options: { title: 'Flows', other: false, nodeValue: 'share', size: { width: 640, height: 400 } } });
  const flows = requireGeometry(layoutResolvedRequest(request)).scene.filter((node) => node.t === 'text' && node.id.startsWith('label:flow:'));
  expect(flows.map((node) => node.t === 'text' && node.lines?.join(''))).toEqual(['300', '100']);
});

// nodeValue false stops printing only: the hover value on each mark must stay, and a sole inflow's ribbon value is no longer printed by the node.
it('prints node names without values and keeps the marks hover values', () => {
  const data: SankeyData = { links: [{ source: 'a', target: 'b', value: 500 }] };
  const request = resolveChartRequest({ type: 'sankey', data, options: { title: 'Flows', size: { width: 640, height: 400 }, nodeValue: false } });
  const geometry = requireGeometry(layoutResolvedRequest(request));
  const node = geometry.scene.find((item) => item.id === 'mark:node:a');
  expect(node?.display?.value).toBe('500');
  const nodeLabel = geometry.scene.find((item) => item.id === 'label:node:a');
  expect(nodeLabel?.t === 'text' && nodeLabel.lines).toEqual(['a']);
  expect(geometry.labels.some((label) => label.id.startsWith('flow:'))).toBe(true);
});

// A blank name wraps to no line, and the chart then failed to draw at the widths where name and value need two lines.
it('draws a node with an empty label at every width', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  const links = ids.slice(1).map((target, i) => ({ source: ids[i]!, target, value: 12000 - i * 1500 }));
  const nodes = ids.map((id) => ({ id, label: id === 'b' || id === 'd' ? '' : `Stage ${id}` }));
  for (const width of [360, 450, 640]) expect(draw({ links, nodes }, { size: { width } }).labels.find((label) => label.id === 'node:b')!.hidden).toBeUndefined();
});

// A label nudged off its bar by the author got the leader that marks a label the crowded column moved.
it('draws no leader for a node label moved by about a line', () => {
  const data: SankeyData = { links: [{ source: 'a', target: 'b', value: 60 }, { source: 'a', target: 'c', value: 3 }] };
  const leader = (options: Record<string, unknown>) => draw(data, options).labels.find((label) => label.id === 'node:c')!.leader;
  expect(leader({})).toBeUndefined();
  expect(leader({ labelOffsets: { 'node:c': { y: -11 } } })).toBeUndefined();
});

// One small link left no shared step, and the nodes printed "1.5004B" beside "400.4M".
it('keeps one magnitude for the nodes when a small link fits no shared step', () => {
  // Default number rule: before "a 1,500M", "u 400.4M".
  const data: SankeyData = { links: [{ source: 'a', target: 't', value: 1_500_000_000 }, { source: 'a', target: 'u', value: 400_000 }, { source: 'b', target: 'u', value: 400_000_000 }] };
  const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'sankey', data, options: { title: 'Flows', size: { width: 720, height: 400 } } })));
  const text = (id: string) => geometry.scene.find((item) => item.id === id && item.t === 'text');
  expect(['label:node:a', 'label:node:u'].map((id) => { const node = text(id); return node?.t === 'text' && node.lines?.join(' '); })).toEqual(['a 1.50B', 'u 0.40B']);
  expect(geometry.scene.find((item) => item.id === 'mark:link:a>u')?.display?.value).toBe('400k');
});

// At 480 px both gutters fitted only with 'Engineer-ing' and 'Administr-ation', while a narrower chart printed the names whole.
it('keeps names whole where a form with less gutter has the room', () => {
  const links = [
    ...[['Engineering', 41], ['Sales', 23], ['Administration', 20]].map(([target, value]) => ({ source: 'Operating budget', target: target as string, value: value as number })),
    { source: 'Engineering', target: 'Cloud services', value: 41 }, { source: 'Sales', target: 'Staff', value: 23 }, { source: 'Administration', target: 'Staff', value: 20 },
  ];
  for (const width of [340, 420, 460, 480, 520, 640]) {
    const { svg } = draw({ links }, { size: { width, height: 400 }, nodeValue: 'value-share' });
    for (const name of ['Engineering', 'Administration', 'Operating']) expect(svg, `${name} at ${width}`).toMatch(new RegExp(`>${name}\\b`));
  }
});

// A name that moved onto the flow to stay whole covered the value of a flow.
it.each([
  [340, [['Gas', 'Manufacturing', 120], ['Gas', 'Households', 90], ['Wind', 'Telecommunications', 60], ['Wind', 'Households', 45], ['Solar', 'Transport', 50], ['Solar', 'Telecommunications', 25]], ['90', '60', '45', '25']],
  [480, [['Subscriptions', 'Manufacturing', 112], ['Telecommunications', 'Administration', 42], ['Partnerships', 'Administration', 97], ['Partnerships', 'Operations', 38], ['Administration', 'Staff', 74], ['Engineering', 'Infrastructure', 16], ['Manufacturing', 'Staff', 47], ['Manufacturing', 'Cloud services', 19]], ['42', '97', '47']],
] as const)('keeps the flow values beside long names at %i px', (width, rows, values) => {
  const { labels } = draw({ links: rows.map(([source, target, value]) => ({ source, target, value })) }, { size: { width }, target: 'dashboard' });
  const flows = labels.filter((label) => label.id.startsWith('flow:') && !label.hidden).map((label) => label.text);
  expect(flows).toEqual(expect.arrayContaining([...values]));
});

// On a narrow card two stage headings ran into each other ("LandingOutcome") or one was dropped.
it('keeps stage headings apart and drops none on a narrow card', () => {
  const definition = { links: [{ source: 'Search', target: 'Product page', value: 420 }, { source: 'Social', target: 'Home page', value: 260 }, { source: 'Product page', target: 'Purchase', value: 205 }, { source: 'Home page', target: 'Left the site', value: 385 }],
    stages: ['Channel', 'Landing page', 'Outcome'].map((label) => ({ id: label, label })) };
  for (const width of [300, 340, 380, 420, 460]) {
    const geometry = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'sankey', data: definition, options: { title: 'Flows', size: { width, height: 400 } } })));
    const headings = geometry.labels.filter((label) => label.kind === 'axisTitle' && !label.hidden).map((label) => label.rect).sort((a, b) => a.x - b.x);
    expect(headings, `headings at ${width}`).toHaveLength(3);
    for (const i of [1, 2]) expect(headings[i]!.x - headings[i - 1]!.x - headings[i - 1]!.w, `gap at ${width}`).toBeGreaterThan(7.9);
  }
});

// Two node labels 2 px apart read as the lines of one label, although the column had free room below them.
it('keeps stacked node labels apart where the column has room, and loses no label for it', async () => {
  const { getFixtures } = await import('../src/fixtures');
  const { data: budget, options } = getFixtures('sankey').find((item) => item.id === 'budget-departments')!;
  const labels = (target: string, width: number) => requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'sankey', data: budget, options: { ...options, target, size: { width } } } as never))).labels;
  const [admin, operations] = ['admin', 'operations'].map((id) => labels('report', 390).find((label) => label.id === `node:${id}`)!.rect);
  expect(operations!.y - admin!.y - admin!.h).toBeGreaterThan(5);
  // At 420 px on a slide the wider stack would push a label onto the 17 of the flow from Sales to Staff.
  expect(labels('slide', 420).find((label) => label.id === 'flow:sales>staff')?.hidden).toBeFalsy();
});
