import { describe, expect, it } from 'vitest';
import '../src/core/charts';
import { render } from '../src/cli/render';
import { getFixtures } from '../src/fixtures';
import { layoutResolvedRequest, resolveChartRequest } from '../src/core/request';
import { contrastRatio } from '../src/core/color';
import { paintColor, resolveTheme } from '../src/core/theme';

const notation = (id: string): string => {
  const { data, options } = getFixtures('diagram').find((entry) => entry.id === id)!;
  return (render({ spec: { type: 'diagram', data, options: { ...options, theme: 'notation' } } as any, format: 'svg', return: ['svg'] } as any).body as any).svg;
};
const texts = (svg: string, part: string): string[] =>
  [...svg.matchAll(new RegExp(`<text[^>]*data-part="${part}"[^>]*>(.*?)</text>`, 'g'))].map((match) => match[1]!.replace(/<[^>]+>/g, ''));

describe('diagram text under the notation unit', () => {
  // Notation's 4 px unit left no room for callout digits and group titles: the discs drew blank and the frames drew a gap with no title.
  it('draws callout digits and group titles', () => {
    expect(texts(notation('nested-service'), 'diagramBadge')).toEqual(['1', '2']);
    expect(texts(notation('journey-attribution'), 'diagramGroup')).toContain('Personal data');
    expect(texts(notation('portfolio-health-sampler'), 'diagramGroup')).toContain('On track');
  });
});

describe('architecture columns', () => {
  // An eight-step chain at 1600 px wrapped its last node to a second row and dropped the long labels between the steps.
  it('keeps a chain in one row where its nodes fit, and draws the labels between them', () => {
    const steps = Array.from({ length: 8 }, (_, index) => ({ id: `n${index + 1}`, kind: 'entity', shape: { kind: 'roundedRect' }, label: `Step ${index + 1}`, role: 'primary' }));
    const verbs = ['Request', 'Validated order', 'Approved', 'Scheduled job', 'Processed', 'Shipped goods', 'Delivered'];
    const edges = verbs.map((verb, index) => ({ id: `e${index + 1}`, source: { nodeId: `n${index + 1}` }, target: { nodeId: `n${index + 2}` }, label: `${verb} and then more detail text` }));
    const spec = { type: 'diagram', data: { nodes: steps, edges }, options: { variant: 'architecture', title: 'Eight step chain', source: 'Invented', size: { width: 1600 } } };
    const geometry = layoutResolvedRequest(resolveChartRequest(spec as never)) as any;
    expect(new Set(geometry.marks.nodes.map((node: any) => node.rect.y)).size).toBe(1);
    expect(geometry.labels.filter((label: any) => label.id.startsWith('edge-label:') && !label.hidden)).toHaveLength(7);
  });

  // At 720 px the column cap kept a nested zone in one band, every such layout failed to route, and the
  // band break that drew at 480 px was never tried, so the wider canvas was refused.
  it('still tries the band break of a narrower width, so a wider canvas still draws', () => {
    const node = (id: string, label: string, groupId: string, track: string) => ({ id, kind: 'step', shape: { kind: 'rectangle' }, label: `${label} and its much longer descriptive name`, groupId, track });
    const spec = (width: number) => ({ type: 'diagram', data: {
      groups: [{ id: 'public', title: 'Public edge' }, { id: 'region', title: 'Hosting region' }, { id: 'cluster', title: 'Service cluster', parentId: 'region' },
        { id: 'runtime', title: 'Protected runtime', parentId: 'cluster' }, { id: 'data', title: 'Data stores', parentId: 'region' }],
      nodes: [node('gateway', 'API gateway', 'public', 'request'), node('router', 'Request router', 'cluster', 'request'), node('workers', 'Model workers', 'runtime', 'request'),
        node('keys', 'Key service', 'runtime', 'state'), node('sessions', 'Session store', 'data', 'request'), node('ledger', 'Audit ledger', 'data', 'state')],
      edges: [
        { id: 'in', source: { nodeId: 'gateway' }, target: { nodeId: 'router' } },
        { id: 'run', source: { nodeId: 'router' }, target: { nodeId: 'workers' } },
        { id: 'seal', source: { nodeId: 'keys' }, target: { nodeId: 'workers' }, label: 'Keys and its much longer descriptive name' },
        { id: 'write', source: { nodeId: 'workers' }, target: { nodeId: 'sessions' } },
        { id: 'audit', source: { groupId: 'runtime' }, target: { nodeId: 'ledger' }, label: 'Audit trail and its much longer descriptive name' },
      ],
    }, options: { variant: 'architecture', title: 'Only the runtime reads the keys', size: { width } } });
    for (const width of [480, 720]) expect((render({ spec: spec(width), format: 'svg' } as never).body as any).ok, `${width} px`).toBe(true);
  });

  // A wide edge label asked for room in a row gutter already as tall as it needs, so nothing grew:
  // the diagram drew at 400 px and was refused at 440 px.
  it('seats a wide edge label in a row that can still grow, so a wider canvas still draws', () => {
    const node = (id: string, label: string, groupId: string, track: string, shape = 'rectangle') => ({ id, kind: 'step', shape: { kind: shape }, label: `${label} and its much longer descriptive name`, groupId, track });
    const label = (text: string) => `${text} and its much longer descriptive name`;
    const spec = (width: number) => ({ type: 'diagram', theme: 'notation', data: {
      groups: [{ id: 'intake', title: 'Regional intake and validation services' }, { id: 'core', title: 'Central settlement and reconciliation platform' }],
      nodes: [{ ...node('gateway', 'Cross-border payment instruction gateway', 'intake', 'main'), secondaryLabel: 'Validates every incoming instruction' },
        node('screen', 'Sanctions and counterparty screening service', 'intake', 'side'),
        node('ledger', 'Multi-currency general ledger posting engine', 'core', 'main', 'store'), node('recon', 'End-of-day reconciliation and exception workbench', 'core', 'side')],
      edges: [
        { id: 'post', source: { nodeId: 'gateway' }, target: { nodeId: 'ledger' }, label: label('Validated instructions') },
        { id: 'check', source: { nodeId: 'gateway' }, target: { nodeId: 'screen' } },
        { id: 'match', source: { nodeId: 'ledger' }, target: { nodeId: 'recon' }, label: label('Posted entries') },
        { id: 'reject', source: { nodeId: 'recon' }, target: { nodeId: 'gateway' }, label: label('Rejected items'), flow: 'return', dash: 'dashed' },
      ],
    }, options: { variant: 'architecture', title: 'Every payment passes screening before it posts', size: { width }, target: 'print' } });
    for (const width of [400, 440]) expect((render({ spec: spec(width), format: 'svg' } as never).body as any).ok, `${width} px`).toBe(true);
  });
});

describe('architecture shared runs', () => {
  // Shop > Order, App > Order, App > Customer and Shop > Order, Shop > Customer, App > Customer drew the same lines, so the reader saw a connection that is not in the data.
  it('draws two different sets of connections differently', () => {
    const node = (id: string, groupId: string) => ({ id, kind: 'entity', shape: { kind: 'rectangle' }, label: id, groupId });
    const ends = (pairs: string[][]) => {
      const spec = { type: 'diagram', data: {
        groups: [{ id: 'g0', title: 'Channels' }, { id: 'g1', title: 'Services' }], nodes: [node('Shop', 'g0'), node('App', 'g0'), node('Order', 'g1'), node('Customer', 'g1')],
        edges: pairs.map(([source, target]) => ({ id: `${source}-${target}`, source: { nodeId: source }, target: { nodeId: target } })),
      }, options: { variant: 'architecture', title: 'Connections', size: { width: 600 } } };
      const edges = (layoutResolvedRequest(resolveChartRequest(spec as never)) as any).marks.edges;
      return [...new Set(edges.flatMap(({ route: { points } }: any) => [points[0], points.at(-1)]).map(({ x, y }: any) => `${x}:${y}`))].sort();
    };
    expect(ends([['Shop', 'Order'], ['App', 'Order'], ['App', 'Customer']])).not.toEqual(ends([['Shop', 'Order'], ['Shop', 'Customer'], ['App', 'Customer']]));
  });
});

describe('architecture refusals', () => {
  const node = (id: string, label: string, groupId: string, secondaryLabel?: string) => ({ id, kind: 'step', shape: { kind: 'rectangle' }, label, groupId, ...(secondaryLabel ? { secondaryLabel } : {}) });
  const edge = (source: string, target: string, label?: string, flow?: string) => ({ id: `${source}-${target}`, source: { nodeId: source }, target: { nodeId: target }, ...(label ? { label } : {}), ...(flow ? { flow } : {}) });
  const check = 'Consent and schema check';
  // A label whose gutter two lines split was refused from 610 to 850 px, and a crowded column at 400 px, while narrower canvases drew.
  it.each([
    ['a split gutter', [580, 640, 720, 840], { groups: [{ id: 'g0', title: 'Sources' }], nodes: [node('a', 'CRM', 'g0', check), node('b', 'Reporting dashboards', 'g0'), node('c', 'Shop', 'g0'), node('d', 'Finance', 'g0', check)],
      edges: [edge('a', 'b'), edge('c', 'd', 'Consented records only'), edge('a', 'd', 'Sync'), edge('d', 'a', 'Feedback', 'return')] }],
    ['a crowded column', [380, 400, 420], { groups: [{ id: 'g0', title: 'Sources' }, { id: 'g1', title: 'Platform and storage' }], nodes: [node('a', 'Finance', 'g0', check), node('b', 'Reporting dashboards', 'g1', check), node('c', 'CRM', 'g0'), node('d', 'Ledger', 'g0')],
      edges: [edge('a', 'b', 'Real-time event stream'), edge('c', 'd', 'Nightly batch load'), edge('a', 'c', 'Real-time event stream'), edge('b', 'd', 'Sync'), edge('d', 'a', 'Feedback', 'return')] }],
  ] as const)('draws %s at every width above the first that draws', (_, widths, data) => {
    for (const width of widths) expect((render({ spec: { type: 'diagram', data, options: { variant: 'architecture', title: 'Four systems', target: 'print', size: { width } } }, format: 'svg' } as never).body as any).ok, `${width} px`).toBe(true);
  });
});

describe('diagram inset heading and columns', () => {
  const fixture = getFixtures('diagram').find((entry) => entry.id === 'inset-no-heading')!;
  const body = (inset: object) => render({ spec: { type: 'diagram', data: { ...(fixture.data as object), inset: { title: 'Service levels', rows: [{ label: 'Failed loads', value: '3' }], ...inset } }, options: fixture.options } as never, format: 'svg' } as never).body as any;
  // The title must leave the drawing.
  it('draws no title', () => {
    const { svg } = body({ heading: false });
    expect(svg.replace(/<(title|desc)[^>]*>.*?<\/\1>/gs, '')).not.toContain('Service levels');
  });
  // Right-aligned names must share one edge, also where the values differ in width.
  it('aligns the inset names to one edge', () => {
    const inset = { title: 'Service levels', rows: [{ label: 'Failed loads', value: '3' }, { label: 'Tables', value: '41 of 44' }], columnOverrides: { label: { align: 'right' } } };
    const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'diagram', data: { ...(fixture.data as object), inset }, options: { ...fixture.options, size: { width: 960 } } } as never)) as any;
    const rects = geometry.labels.filter((label: any) => /inset-label:row:\d+:label/.test(label.id)).map((label: any) => label.rect);
    expect(rects).toHaveLength(2);
    expect(Math.abs(rects[0].x + rects[0].w - rects[1].x - rects[1].w)).toBeLessThanOrEqual(1);
  });
  // The helper's warning says options; the inset lives in data, so a fix must point there.
  it('warns on a wrong column under data.inset', () => {
    const warning = body({ columnOverrides: { nope: { width: 90 } } }).warnings.find((item: any) => item.code === 'generated-id-unknown');
    expect(warning.path).toBe('/data/inset/columnOverrides/nope');
  });
});

describe('diagram edge labels', () => {
  // An edge label that found no seat was left out of the drawing while the reading counted no dropped label.
  it('counts an edge label it cannot seat as dropped in the reading', () => {
    const node = (id: string, label: string, x: number, y: number) => ({ id, kind: 'entity', shape: { kind: 'roundedRect' }, label, position: { x, y } });
    const edge = (id: string, target: string, label: string) => ({ id, source: { nodeId: 'r' }, target: { nodeId: target }, label, routing: 'straight' });
    const spec = { type: 'diagram', data: {
      nodes: [node('r', 'Root', 0.5, 0.1), node('a', 'Alpha', 0.3, 0.5), node('b', 'Beta', 0.7, 0.5), node('c', 'Gamma', 0.5, 0.9)],
      edges: [
        edge('e1', 'a', 'A very long edge label that cannot fit anywhere near this short route at all'),
        edge('e2', 'b', 'Another very long label that also cannot find a clear place near the route'),
        edge('e3', 'c', 'Third long label crossing the others in a tight space of the drawing'),
      ],
    }, options: { variant: 'hierarchy', title: 'Unplaced edge labels', source: 'Invented' } };
    const body = render({ spec, format: 'svg', return: ['reading'] } as never).body as any;
    const unseated = body.warnings.filter((warning: any) => warning.code === 'diagram-edge-label-unplaced').map((warning: any) => `edge-label:${warning.owner.segmentId}`);
    expect(unseated.length).toBeGreaterThan(0);
    expect(body.reading.labelsDropped).toBeGreaterThanOrEqual(unseated.length);
    expect(body.reading.omissions.map((omission: any) => omission.labelId)).toEqual(expect.arrayContaining(unseated));
  });
});

describe('diagram hierarchy group titles', () => {
  // A group title that grew over a neighbouring branch covered that branch's edge entry, so 840 px refused what 600 px drew.
  it('keeps a widened group title clear of a neighbour edge, so a wider canvas still draws', () => {
    const branch = (index: number, groupId?: string) => ({ id: `b${index}`, kind: 'entity', shape: { kind: 'roundedRect' }, label: `Branch ${index} and its much longer descriptive name`, ...(groupId ? { groupId } : {}) });
    const spec = (width: number) => ({ type: 'diagram', data: {
      nodes: [{ id: 'root', kind: 'entity', shape: { kind: 'roundedRect' }, label: 'Root and its much longer descriptive name' }, branch(1), branch(2), branch(3, 'group'), branch(4)],
      groups: [{ id: 'group', title: 'An invented group title that needs two lines', role: 'secondary' }],
      edges: [1, 2, 3, 4].map((index) => ({ id: `e${index}`, source: { nodeId: 'root' }, target: { nodeId: `b${index}` } })),
    }, options: { variant: 'hierarchy', size: { width } } });
    for (const width of [600, 840]) expect((render({ spec: spec(width), format: 'svg' } as never).body as any).ok, `${width} px`).toBe(true);
  });
});

describe('org chart names', () => {
  // Two names of about 40 characters had the chart refused at a set height, although the same chart with short names drew.
  it('wraps long names to two lines where a set height leaves no other form', () => {
    const shape = { kind: 'roundedRect' };
    const names = ['Product management and customer research', 'Delivery and service operations worldwide', 'Markets'];
    const data = { nodes: [{ id: 'root', kind: 'entity', shape, label: 'Executive team' }, ...names.flatMap((label, i) => [{ id: `b${i}`, kind: 'entity', shape, label }, ...[1, 2].map((n) => ({ id: `t${i}${n}`, kind: 'entity', shape, label: `Team ${n}` }))])],
      edges: names.flatMap((_, i) => [{ id: `e${i}`, source: { nodeId: 'root' }, target: { nodeId: `b${i}` } }, ...[1, 2].map((n) => ({ id: `f${i}${n}`, source: { nodeId: `b${i}` }, target: { nodeId: `t${i}${n}` } }))]) };
    for (const width of [600, 720]) {
      const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'diagram', data, options: { variant: 'hierarchy', title: 'Teams', size: { width, height: 360 } } } as never)) as any;
      expect(geometry.warnings.filter((warning: any) => warning.severity === 'error'), `errors at ${width}`).toEqual([]);
      expect(geometry.labels.find((label: any) => label.id === 'node-label:b0')?.lines, `name at ${width}`).toEqual(['Product management and', 'customer research']);
    }
  });
});

describe('org chart functions', () => {
  // Name and function stood apart in one weight, with the function on the lower box edge and every box in its own width.
  it('sets the function directly below a bold name, in equal boxes per level', () => {
    const shape = { kind: 'roundedRect' };
    const people: [string, string, string][] = [['r', 'First Person', 'Chief executive'], ['a', 'Second Person', 'Finance'], ['b', 'Third Person', 'Marketing and sales'], ['a1', 'Fourth Person', 'Controlling'], ['b1', 'Fifth Person', 'Key accounts']];
    const data = { nodes: people.map(([id, label, secondaryLabel]) => ({ id, kind: 'entity', shape, label, secondaryLabel })),
      edges: [['r', 'a'], ['r', 'b'], ['a', 'a1'], ['b', 'b1']].map(([from, to]) => ({ id: `${from}-${to}`, source: { nodeId: from }, target: { nodeId: to } })) };
    for (const width of [380, 720, 1200]) {
      const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'diagram', data, options: { variant: 'hierarchy', title: 'Team', size: { width } } } as never)) as any;
      const box = (id: string) => geometry.marks.nodes.find((node: any) => node.id === id).rect;
      expect([box('a').w, box('a1').w], `widths at ${width}`).toEqual([box('b').w, box('b1').w]);
      for (const [id] of people) {
        const [name, second] = ['node', 'secondary'].map((kind) => geometry.labels.find((label: any) => label.id === `${kind}-label:${id}`));
        expect(second.rect.y - name.rect.y - name.rect.h, `${id} line gap at ${width}`).toBeLessThan(5);
        expect(Math.abs(name.rect.y - box(id).y - (box(id).y + box(id).h - second.rect.y - second.rect.h)), `${id} centred at ${width}`).toBeLessThan(2);
      }
    }
    const { svg } = render({ spec: { type: 'diagram', data, options: { variant: 'hierarchy', title: 'Team', size: { width: 720 } } }, format: 'svg', return: ['svg'] } as any).body as any;
    const weight = (label: string) => Number(svg.match(new RegExp(`<text[^>]*font-weight="(\\d+)"[^>]*>(?:<tspan[^>]*>)?${label}<`))?.[1]);
    expect(weight('Second Person')).toBeGreaterThan(weight('Finance'));
  });
});

describe('issue tree questions', () => {
  // A tree with full questions was refused below 566 px, because no form wrapped its labels.
  it('wraps full questions on a phone card, and rows grow with their lines', () => {
    const shape = { kind: 'roundedRect' };
    const labels = { q: 'How can we lift operating margin by three points within two years?', a: 'Can we grow revenue without adding cost?', b: 'Can we free up capital?',
      a1: 'Raise prices on the products where customers do not compare', a2: 'Sell more to existing customers' };
    const data = { nodes: Object.entries(labels).map(([id, label]) => ({ id, kind: 'driver', shape, label })),
      edges: [['q', 'a'], ['q', 'b'], ['a', 'a1'], ['a', 'a2']].map(([from, to]) => ({ id: `${from}-${to}`, source: { nodeId: from }, target: { nodeId: to } })) };
    for (const width of [340, 380, 500]) {
      const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'diagram', data, options: { variant: 'issue-tree', title: 'Margin', size: { width } } } as never)) as any;
      expect(geometry.warnings.filter((warning: any) => warning.severity === 'error'), `errors at ${width}`).toEqual([]);
      for (const [id, text] of Object.entries(labels)) {
        const label = geometry.labels.find((entry: any) => entry.id === `node-label:${id}`);
        const { rect } = geometry.marks.nodes.find((node: any) => node.id === id);
        expect(label.lines.join(' '), `${id} at ${width}`).toBe(text);
        expect(label.rect.y >= rect.y && label.rect.y + label.rect.h <= rect.y + rect.h, `${id} inside its box at ${width}`).toBe(true);
      }
    }
  });
});

describe('diagram hierarchy group frames', () => {
  // Five framed branches at 600 px drew frames over each other and behind the next branch, with one title cut by a frame line.
  it('keeps the frames of neighbouring branches apart and on one top line', () => {
    const shape = { kind: 'roundedRect' };
    const branches = [1, 2, 3, 4, 5].flatMap((n) => [{ id: `b${n}`, kind: 'entity', shape, label: `Regional unit ${n}`, groupId: `g${n}` }, { id: `t${n}`, kind: 'entity', shape, label: `Team ${n}`, groupId: `g${n}` }]);
    const data = { nodes: [{ id: 'root', kind: 'entity', shape, label: 'Chief executive' }, ...branches], groups: [1, 2, 3, 4, 5].map((n) => ({ id: `g${n}`, title: `Group ${n}` })),
      edges: [1, 2, 3, 4, 5].flatMap((n) => [{ id: `e${n}`, source: { nodeId: 'root' }, target: { nodeId: `b${n}` } }, { id: `f${n}`, source: { nodeId: `b${n}` }, target: { nodeId: `t${n}` } }]) };
    for (const width of [600, 720, 800]) {
      const { marks } = layoutResolvedRequest(resolveChartRequest({ type: 'diagram', data, options: { variant: 'hierarchy', title: 'Units', size: { width } } } as never)) as any;
      const frames = marks.groups.map((group: any) => group.bounds);
      for (let i = 1; i < frames.length; i++) expect(frames[i].x - frames[i - 1].x - frames[i - 1].w, `frames ${i} at ${width}`).toBeGreaterThan(2);
      expect(new Set(frames.map((frame: any) => frame.y)).size, `top line at ${width}`).toBe(1);
    }
  });

  // A group title on two lines took the room of the root's line, which then doubled back beside the arrowhead and ran along the frame.
  it('runs the root line straight above a group title on two lines', () => {
    const { data, options } = getFixtures('diagram').find((entry) => entry.id === 'four-child-start-arrow')!;
    const { marks } = layoutResolvedRequest(resolveChartRequest({ type: 'diagram', data, options } as never)) as any;
    const bus = new Set(marks.edges.map((edge: any) => edge.route.points[1].y));
    expect(bus.size).toBe(1);
    expect([...bus][0]).toBeLessThan(marks.groups[0].bounds.y);
  });
});

describe('diagram step numbers', () => {
  // The number took the step's own fill on a white disc: 1.20:1 for a muted step, 2.00:1 for a warning.
  it('reads at the text floor on its disc for every role, on a light and a dark page', () => {
    const roles = ['primary', 'secondary', 'muted', 'good', 'warn', 'bad'];
    const nodes = roles.map((role, index) => ({ id: role, kind: 'step', shape: { kind: 'chevron' }, label: `Step ${index}`, role }));
    for (const preset of ['standard', 'standard-dark'] as const) {
      const theme = resolveTheme(preset);
      const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'diagram', data: { nodes }, options: { variant: 'linear-process', title: 'Steps', theme: preset, size: { width: 560 } } } as never)) as any;
      const numbers = geometry.labels.filter((label: any) => label.id.startsWith('badge-label:') && !label.hidden);
      expect(numbers).toHaveLength(roles.length);
      for (const label of numbers) expect(contrastRatio(paintColor(theme, label.ink), theme.color.background), `${preset} ${label.owner.pointId}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('diagram sibling order', () => {
  // Siblings without an order came out in the alphabetical order of their edge ids.
  it('places children by their position in nodes in every tree layout', () => {
    const spec = (variant: string, kind: string, extra: object) => ({ type: 'diagram', data: {
      nodes: ['Root', 'Zeta', 'Alpha', 'Zeta one', 'Zeta two', 'Alpha one', 'Alpha two'].map((label) => ({ id: label, kind, shape: { kind: 'roundedRect' }, label, ...extra })),
      edges: [['Root', 'Zeta', 'b'], ['Root', 'Alpha', 'a'], ['Zeta', 'Zeta one', 'd'], ['Zeta', 'Zeta two', 'c'], ['Alpha', 'Alpha one', 'f'], ['Alpha', 'Alpha two', 'e']]
        .map(([source, target, id]) => ({ id, source: { nodeId: source }, target: { nodeId: target } })),
    }, options: { variant, title: 'Order', size: { width: 720 } } });
    for (const [variant, kind] of [['issue-tree', 'issue'], ['hierarchy', 'entity']] as const) for (const extra of [{}, { secondaryLabel: 'Detail' }]) {
      const at = new Map((layoutResolvedRequest(resolveChartRequest(spec(variant, kind, extra) as never)) as any).marks.nodes.map((node: any) => [node.id, node.rect.x + node.rect.y]));
      for (const [first, second] of [['Zeta', 'Alpha'], ['Zeta one', 'Zeta two'], ['Alpha one', 'Alpha two']]) expect(at.get(first) as number, `${variant} ${JSON.stringify(extra)} ${first}`).toBeLessThan(at.get(second) as number);
    }
  });
});

describe('issue tree edge labels', () => {
  // An edge label was lost beside free width, or stood on the trunk that all children share, so it read as the label of every child.
  it.each([480, 560, 700, 830, 1100])('stands on the run of its own child at %i px', (width) => {
    const edges = [['Operating profit', 'Revenue', 'plus 4%'], ['Operating profit', 'Cost', 'minus 2%'], ['Revenue', 'Price per unit', 'price effect'],
      ['Revenue', 'Units sold', 'volume effect'], ['Cost', 'Fixed cost', 'rent and staff'], ['Cost', 'Variable cost', 'materials']] as const;
    const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'diagram', data: {
      nodes: ['Operating profit', 'Revenue', 'Cost', 'Price per unit', 'Units sold', 'Fixed cost', 'Variable cost'].map((label) => ({ id: label, kind: 'issue', shape: { kind: 'roundedRect' }, label })),
      edges: edges.map(([source, target, label], index) => ({ id: `e${index}`, source: { nodeId: source }, target: { nodeId: target }, label })),
    }, options: { variant: 'issue-tree', title: 'Profit', target: 'dashboard', size: { width } } } as never)) as any;
    const rects = new Map<string, any>(geometry.marks.nodes.map((node: any) => [node.id, node.rect]));
    edges.forEach(([source, target, text], index) => {
      const label = geometry.labels.find((item: any) => item.id === `edge-label:e${index}`);
      expect(label.hidden, text).toBeFalsy();
      const [parent, child] = [rects.get(source), rects.get(target)];
      const trunk = geometry.marks.edges.find((edge: any) => edge.id === `e${index}`).route.segments.find(({ from, to }: any) => from.x === to.x).from.x;
      expect(trunk, text).toBeGreaterThan(parent.x + parent.w);
      expect(label.rect.x, text).toBeGreaterThanOrEqual(trunk);
      expect(label.rect.x + label.rect.w, text).toBeLessThanOrEqual(child.x);
      expect(label.rect.y + label.rect.h, text).toBeLessThanOrEqual(child.y + child.h / 2);
    });
  });
});

describe('diagram cycle arrows', () => {
  // Rings of six and more steps lost the direction of the cycle: the discs left no room for the arrowheads.
  it.each([[6, 300], [6, 420], [7, 640], [8, 400], [10, 480], [10, 900], [12, 1200]])('draws the arrowhead of all %i steps at %i px', (count, width) => {
    const names = ['Sense', 'Plan', 'Execute', 'Learn', 'Adapt', 'Fund', 'Scale', 'Report', 'Check', 'Renew', 'Staff', 'Close'];
    const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'diagram',
      data: { nodes: names.slice(0, count).map((name, order) => ({ id: name, kind: 'step', shape: { kind: 'circle' }, label: `${name}\nDo the work`, order })) },
      options: { variant: 'circular-process', title: 'Cycle', target: 'dashboard', size: { width } } } as never)) as any;
    expect(geometry.warnings.filter((warning: any) => warning.code === 'diagram-arrowhead-unplaced')).toEqual([]);
    expect(geometry.labels.filter((label: any) => label.hidden)).toEqual([]);
    // Every name stays outside the ring, on the far side of its disc.
    const centre = geometry.marks.nodes.reduce((sum: any, { rect }: any) => ({ x: sum.x + (rect.x + rect.w / 2) / count, y: sum.y + (rect.y + rect.h / 2) / count }), { x: 0, y: 0 });
    const away = (rect: any) => Math.hypot(rect.x + rect.w / 2 - centre.x, rect.y + rect.h / 2 - centre.y);
    for (const node of geometry.marks.nodes) expect(away(geometry.labels.find((label: any) => label.id === `node-label:${node.id}`).rect), node.id).toBeGreaterThan(away(node.rect));
  });

  // A circle takes the shorter side of its box, and the arrows ended at the longer one: beside a wide box they pointed at nothing.
  it('ends every arrow on the circle of a step whose box is wider than tall', () => {
    const at = [[0.5, 0.12], [0.85, 0.5], [0.5, 0.88], [0.15, 0.5]];
    const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'diagram',
      data: { nodes: at.map(([x, y], order) => ({ id: `s${order}`, kind: 'step', shape: { kind: 'circle' }, label: `Step ${order + 1}`, order, position: { x, y }, size: { width: 200, height: 40 } })) },
      options: { variant: 'circular-process', title: 'Cycle', size: { width: 720 } } } as never)) as any;
    const rects = new Map<string, any>(geometry.marks.nodes.map((node: any) => [node.id, node.rect]));
    expect(geometry.marks.edges).toHaveLength(4);
    for (const edge of geometry.marks.edges) for (const { nodeId, point } of [edge.source, edge.target]) {
      const rect = rects.get(nodeId);
      expect(Math.hypot(point.x - rect.x - rect.w / 2, point.y - rect.y - rect.h / 2), `${edge.id} at ${nodeId}`).toBeCloseTo(Math.min(rect.w, rect.h) / 2, -1);
    }
  });

  // The room for the arrows can cost a long name its seat on a narrow card. The ring closes up before it is refused.
  it('keeps every name of 12 steps at 400 px', () => {
    const names = ['Sense\nRead market signals', 'Plan\nSet the response', 'Execute\nRun the system', 'Learn\nLock in gains', 'Adapt\nChange the plan', 'Fund\nMove the money',
      'Scale\nRoll out widely', 'Report\nTell the board', 'Check\nCheck the results', 'Renew\nStart again', 'Staff\nHire the team', 'Close\nClose the books'];
    const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'diagram',
      data: { nodes: names.map((label, order) => ({ id: `s${order}`, kind: 'step', shape: { kind: 'circle' }, label, order })) },
      options: { variant: 'circular-process', title: 'Cycle', size: { width: 400 } } } as never)) as any;
    expect(geometry.warnings.filter((warning: any) => warning.severity === 'error')).toEqual([]);
  });
});

describe('diagram perimeter ports', () => {
  // The clockwise perimeter walk from top centre measured a full width before the top-right corner, pushing ports past the corner outside the node and skipping the left half of the top edge.
  it('places every perimeter fraction clockwise from top centre on the node boundary with its outward normal', () => {
    const cases = [
      [0, { x: 0, y: -1 }],
      [0.1, { x: 0, y: -1 }],
      [0.25, { x: 1, y: 0 }],
      [0.3, { x: 0, y: 1 }],
      [0.6, { x: 0, y: 1 }],
      [0.75, { x: -1, y: 0 }],
      [0.9, { x: 0, y: -1 }],
      [1, { x: 0, y: -1 }],
    ] as const;
    for (const [perimeter, normal] of cases) {
      const spec = {
        type: 'diagram',
        data: {
          nodes: [
            { id: 'mix', kind: 'entity', shape: { kind: 'rectangle' }, label: 'Mix', position: { x: 0.3, y: 0.5 }, size: { width: 280, height: 60 }, ports: [{ id: 'q', at: { perimeter } }] },
            { id: 'bake', kind: 'entity', shape: { kind: 'rectangle' }, label: 'Bake', position: { x: 0.8, y: 0.5 } },
          ],
          edges: [{ id: 'm2b', source: { nodeId: 'mix', portId: 'q' }, target: { nodeId: 'bake' } }],
        },
        options: { variant: 'hierarchy', title: 'Bread steps', size: { width: 640, height: 300 } },
      };
      const geometry = layoutResolvedRequest(resolveChartRequest(spec as never)) as any;
      expect(geometry.warnings, `perimeter ${perimeter}`).toEqual([]);
      const mix = geometry.marks.nodes.find((node: any) => node.id === 'mix');
      const rect = mix.rect;
      const port = mix.ports[0];
      const start = geometry.marks.edges[0].route.points[0];
      expect(start, `perimeter ${perimeter}`).toEqual(port.point);
      expect(port.normal, `perimeter ${perimeter}`).toEqual(normal);
      const onSide = normal.x !== 0
        ? port.point.x === (normal.x > 0 ? rect.x + rect.w : rect.x)
        : port.point.y === (normal.y > 0 ? rect.y + rect.h : rect.y);
      expect(onSide && port.point.x >= rect.x && port.point.x <= rect.x + rect.w && port.point.y >= rect.y && port.point.y <= rect.y + rect.h, `perimeter ${perimeter}`).toBe(true);
      if (perimeter === 0 || perimeter === 1) expect(port.point).toEqual({ x: rect.x + rect.w / 2, y: rect.y });
      if (perimeter === 0.1) expect(port.point).toEqual({ x: Math.round((rect.x + rect.w / 2 + 0.1 * 2 * (rect.w + rect.h)) * 2) / 2, y: rect.y });
      if (perimeter === 0.9) expect(port.point.x).toBeLessThan(rect.x + rect.w / 2);
    }
  });
});
