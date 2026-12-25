/**
 * An engine fix touches only the member it changes. A spec with variant and
 * title that refuses for an unplaced diagram label gets a fix; applied as an
 * RFC 6902 patch, the fix must keep variant and title. A design advice's fix,
 * applied the same way, must clear the advice and keep the chart drawing.
 */
import { describe, expect, it } from 'vitest';
import '../src/core/charts';
import { render } from '../src/cli/render';
import { getFixtures } from '../src/fixtures';
import { beginSpecParse } from '../src/react/specValidation';
import { layoutResolvedRequest, resolveChartRequest } from '../src/core/request';

type Op = { op: 'add' | 'replace' | 'test' | 'remove'; path: string; value?: unknown };

/** RFC 6902 on plain objects: add and replace set a member, replace needs it to exist. */
function applyPatch(doc: any, patch: readonly Op[]): any {
  const out = structuredClone(doc);
  for (const { op, path, value } of patch) {
    if (op === 'test') continue;
    const keys = path.slice(1).split('/').map((key) => key.replace(/~1/g, '/').replace(/~0/g, '~'));
    const parent = keys.slice(0, -1).reduce((node, key) => node[key], out);
    const last = keys.at(-1)!;
    if (op === 'replace' && !(last in parent)) throw new Error(`replace on a missing member: ${path}`);
    if (Array.isArray(parent) && last === '-') parent.push(structuredClone(value));
    else if (op === 'remove') Array.isArray(parent) ? parent.splice(Number(last), 1) : delete parent[last];
    else parent[last] = structuredClone(value);
  }
  return out;
}

const fixture = () => {
  const { data, options } = getFixtures('diagram').find((entry) => entry.id === 'org-structure')!;
  return structuredClone({ type: 'diagram', data, options }) as any;
};

describe('engine fix patches', () => {
  // A rejected bound must explain the drawn domain and offer a patch that clears the warning on every value-axis family.
  it('repairs min and max bounds that would clip plotted values', () => {
    for (const type of ['bar', 'column', 'line', 'combo', 'dot', 'box', 'variance', 'slope', 'mekko', 'scatter', 'bullet', 'histogram', 'pareto']) {
      const fixture = getFixtures(type)[0]!;
      for (const bound of ['min', 'max'] as const) {
        const spec = structuredClone({ type, data: fixture.data, options: {
          ...fixture.options, ...(type === 'bullet' ? { sharedScale: true } : {}),
          size: { width: 960 }, valueAxis: { [bound]: bound === 'min' ? 1e9 : -1e9 },
        } });
        const first = render({ spec, format: 'svg' }).body as any;
        const code = `value-axis-${bound}-ignored`;
        const warning = first.warnings?.find((item: any) => item.code === code);
        // A dual axis ignores the bound, so the fix removes it: an end at the data has no round ticks.
        expect(warning, `${type}.${bound}`).toMatchObject({ severity: 'warn', fix: [type === 'combo' || type === 'pareto'
          ? { op: 'remove', path: `/options/valueAxis/${bound}` }
          : { op: 'replace', path: `/options/valueAxis/${bound}`, value: expect.any(Number) }] });
        const fixed = render({ spec: applyPatch(spec, warning.fix), format: 'svg' }).body as any;
        expect(fixed.ok, `${type}.${bound}`).toBe(true);
        expect(fixed.warnings.map((item: any) => item.code), `${type}.${bound}`).not.toContain(code);
      }
    }
  });

  it('keeps variant and title when the fix for an unplaced diagram label is applied', () => {
    const spec = fixture();
    spec.options.size = { width: 330, height: 200 };
    const refused = render({ spec, format: 'svg' }).body as any;
    const unplaced = refused.errors.find((error: any) => error.code === 'diagram-node-label-unplaced');
    expect(unplaced.fix).toEqual([{ op: 'replace', path: '/options/size', value: expect.objectContaining({ width: 330 }) }]);

    const fixed = applyPatch(spec, unplaced.fix);
    expect(fixed.options).toMatchObject({ variant: spec.options.variant, title: spec.options.title });
    // The fixed size gets past the label refusal.
    const again = render({ spec: fixed, format: 'svg' }).body as any;
    expect(again.ok).toBe(true);
  });
});

describe('root key fixes', () => {
  const chart = { type: 'column', data: { categories: [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }], series: [{ id: 'rev', label: 'Revenue', values: [12, 19] }] } };

  // A chart sent beside a root version got remove patches for its type and data, and a root title got a remove that dropped it unseen.
  it('applies to a drawing chart that keeps its data, title and unit', () => {
    for (const [spec, kept] of [
      [{ version: 1, ...chart, options: { title: 'Revenue' } }, { title: 'Revenue' }],
      [{ ...chart, title: 'Revenue', unit: 'EUR m' }, { title: 'Revenue', unit: 'EUR m' }],
      [{ ...chart, options: { unit: 'EUR m' }, title: 'Revenue' }, { title: 'Revenue', unit: 'EUR m' }],
      // The fix deleted the author's notes and settings, though options takes them.
      [{ ...chart, footnotes: ['Without one-offs'], variant: 'stacked' }, { footnotes: ['Without one-offs'], variant: 'stacked' }],
    ] as const) {
      const refused = render({ spec, format: 'svg' }).body as any;
      expect(refused.ok).toBe(false);
      const fixed = applyPatch(spec, refused.errors.flatMap((error: any) => error.fix));
      expect(fixed).toMatchObject({ type: 'column', data: chart.data, options: kept });
      expect(render({ spec: fixed, format: 'svg' }).body).toMatchObject({ ok: true });
    }
  });

  // A bare chart with a stray key that is no option name got a move into options, and the fixed chart was refused with no fix.
  it('draws a bare chart after a stray key that no option takes is removed', () => {
    for (const extra of [{ $schema: 'https://boardplot.com/schema/v1/boardplot-doc.json' }, { foo: 1 }, { width: 600 }, { colors: ['#fff'] }, { format: { value: { decimals: 1 } } }, { description: 'd' }, { notes: ['n'] }, { locale: 'de' }, { 'a/b': 1 }, { title: 'Revenue', foo: 1 }]) {
      const spec = { ...chart, ...extra };
      const refused = render({ spec, format: 'svg' }).body as any;
      expect(refused.ok).toBe(false);
      const fixed = applyPatch(spec, refused.errors.flatMap((error: any) => error.fix));
      expect(render({ spec: fixed, format: 'svg' }).body).toMatchObject({ ok: true });
    }
  });

  // Diagram and creative options take no `unit`: the move fix left a chart that was refused again, with no fix. Their unit is removed, their title still moves.
  it('moves a root key only into options that list it', () => {
    for (const [type, id] of [['creative', 'creative-placeholder'], ['diagram', 'org-structure']] as const) {
      const base = fixtureSpec(type, id);
      for (const extra of [{ unit: 'EUR m' }, { title: 'Revenue', unit: 'EUR m', source: 'Finance' }]) {
        const spec = { ...base, ...extra };
        const refused = render({ spec, format: 'svg' }).body as any;
        expect(refused.ok).toBe(false);
        const fixed = applyPatch(spec, refused.errors.flatMap((error: any) => error.fix));
        expect(fixed.options).not.toHaveProperty('unit');
        expect(render({ spec: fixed, format: 'svg' }).body).toMatchObject({ ok: true });
      }
    }
  });

  // The options schema lists `unit` for combo and pyramid, but a moved unit is refused again at layout (series units that differ, a share basis), with no fix; the key moves only when the moved chart draws.
  it('moves a root key only when the moved chart draws', () => {
    for (const [type, id] of [['combo', 'counts-fraction-rate'], ['pyramid', 'workforce-tenure-gender']] as const) {
      const { title: _title, source: _source, ...options } = fixtureSpec(type, id).options;
      const spec = { ...fixtureSpec(type, id), options, source: 'Finance', unit: 'U' };
      const refused = render({ spec, format: 'svg' }).body as any;
      expect(refused.ok).toBe(false);
      const fixed = applyPatch(spec, refused.errors.flatMap((error: any) => error.fix));
      expect(fixed.options).toMatchObject({ source: 'Finance' });
      expect(fixed.options).not.toHaveProperty('unit');
      expect(render({ spec: fixed, format: 'svg' }).body).toMatchObject({ ok: true });
    }
  });

  // The React parse cannot lay a chart out, so its move fix left a chart that was refused again (a share pyramid with a unit, a compact chart with a title); it removes the key.
  it('removes a root key where the caller cannot lay the moved chart out', () => {
    for (const [type, id, extra] of [['pyramid', 'workforce-tenure-gender', { unit: 'U' }], ['kpi', 'note-and-compact', { title: 'Revenue' }]] as const) {
      const spec = { ...fixtureSpec(type, id), ...extra };
      let errors: any[] = [];
      try { beginSpecParse(spec).finish(); } catch (error: any) { errors = error.errors; }
      expect(errors.length).toBeGreaterThan(0);
      const fixed = applyPatch(spec, errors.flatMap((error: any) => error.fix));
      expect(Object.keys(extra).every((key) => !(key in fixed))).toBe(true);
      expect(render({ spec: fixed, format: 'svg' }).body).toMatchObject({ ok: true });
    }
  });

  // The move check laid the chart out at the default size, so a title moved into a KPI card that the --width and --height arguments make too small was refused where removing it draws.
  it('removes a root key when the moved chart is refused at the width and height of the call', () => {
    const spec = { ...fixtureSpec('kpi', 'arr-card'), title: 'Annual recurring revenue by customer segment and region' };
    const refused = render({ spec, width: '300', height: '220', format: 'svg' }).body as any;
    expect(refused.ok).toBe(false);
    const fixed = applyPatch(spec, refused.errors.flatMap((error: any) => error.fix));
    expect(fixed).not.toHaveProperty('title');
    expect(fixed.options).not.toHaveProperty('title');
    expect(render({ spec: fixed, width: '300', height: '220', format: 'svg' }).body).toMatchObject({ ok: true });
  });

  // A stray root key beside charts got a move into a root options that an envelope does not have; the fixed document was refused.
  it('draws an envelope after its stray root key is removed', () => {
    for (const extra of [{ title: 'Revenue' }, { unit: 'EUR m' }, { foo: 1 }, { type: 'column' }]) {
      const spec = { version: 1, charts: [{ name: 'a', ...chart }], ...extra };
      const refused = render({ spec, format: 'svg' }).body as any;
      expect(refused.ok).toBe(false);
      const fixed = applyPatch(spec, refused.errors.flatMap((error: any) => error.fix));
      expect(render({ spec: fixed, format: 'svg' }).body).toMatchObject({ ok: true });
    }
  });

  // A bare-chart fix must preserve locale, subtitle and source values that work in chart options.
  it('moves accepted object and array values into bare-chart options and warns on unsupported document locale types', () => {
    const sales = {
      type: 'column',
      data: {
        categories: [{ id: 'x', label: 'East' }, { id: 'y', label: 'West' }],
        series: [{ id: 'r', label: 'Sales', values: [1520.5, -310.25], format: '0.0' }],
      },
      options: { title: 'Sales by side' },
    };
    const locale = { language: 'de', decimal: ',' };
    const bareRefused = render({ spec: { ...sales, locale }, format: 'svg' }).body as any;
    expect(bareRefused.ok).toBe(false);
    expect(bareRefused.errors).toEqual([expect.objectContaining({
      code: 'unknown-field',
      path: '/locale',
      suggest: "Move 'locale' into options.",
      fix: [
        { op: 'add', path: '/options/locale', value: locale },
        { op: 'remove', path: '/locale' },
      ],
    })]);
    const bareFixed = applyPatch({ ...sales, locale }, bareRefused.errors[0].fix);
    const bareDrawn = render({ spec: bareFixed, format: 'svg', return: ['svg'] }).body as any;
    expect(bareDrawn.ok).toBe(true);
    expect(bareDrawn.svg).toContain('1.520,5');
    expect(bareDrawn.svg).toContain('−310,3');

    for (const [key, value] of [
      ['subtitle', { measure: 'Sales', period: '2026' }],
      ['subtitle', ['EUR m', '2026']],
      ['source', ['Company filings', 'Finance']],
    ] as const) {
      const spec = { ...sales, [key]: value };
      const refused = render({ spec, format: 'svg' }).body as any;
      expect(refused.errors[0]).toMatchObject({ code: 'unknown-field', suggest: `Move '${key}' into options.` });
      const fixed = applyPatch(spec, refused.errors[0].fix);
      expect(fixed.options[key]).toEqual(value);
      expect(render({ spec: fixed, format: 'svg' }).body).toMatchObject({ ok: true });
    }

    for (const [key, bad] of [['locale', { decimal: ';' }], ['subtitle', {}], ['source', [7]]] as const) {
      const spec = { ...sales, [key]: bad };
      const refused = render({ spec, format: 'svg' }).body as any;
      expect(refused.errors[0]).toMatchObject({
        code: 'unknown-field',
        suggest: `Remove '${key}'.`,
        fix: [{ op: 'remove', path: `/${key}` }],
      });
      const fixed = applyPatch(spec, refused.errors[0].fix);
      expect(fixed.options).not.toHaveProperty(key);
      expect(render({ spec: fixed, format: 'svg' }).body).toMatchObject({ ok: true });
    }

    for (const unsupported of [7, ['de']]) {
      const envelope = { version: 1, locale: unsupported, charts: [{ name: 'sales', ...sales }] };
      expect(render({ spec: envelope, format: 'svg' }).body).toMatchObject({
        ok: true,
        warnings: expect.arrayContaining([expect.objectContaining({ code: 'locale-ignored', severity: 'warn', path: '/locale' })]),
      });
    }
  });

  // A typo in the document locale can silently change the number marks on every chart.
  it('reports an unknown locale key at the document root', () => {
    const spec = { version: 1, locale: { decimal: ',', thousnds: ' ' }, charts: [{ name: 'sales', ...chart }] };
    const finding = expect.objectContaining({ code: 'unknown-option', path: '/locale/thousnds' });
    expect(render({ spec, return: ['svg'] }).body).toMatchObject({ ok: false, errors: [finding] });
    expect(() => beginSpecParse(spec)).toThrow(expect.objectContaining({ errors: [finding] }));
  });
});

// A panel that sets only its language must keep the document's number marks in the chart and the grid legend.
it('inherits document number marks in grids with automatic and explicit columns', () => {
  const panel = {
    id: 'sales', type: 'treemap',
    data: { items: [
      { id: 'a', group: 'east', value: 1345.6 },
      { id: 'b', group: 'east', value: 200.1 },
      { id: 'c', group: 'west', value: 450.3 },
    ] },
    options: { format: '0.0', locale: 'fr', legend: 'none' },
  };
  const charts = [1, [1]].map((columns, index) => ({
    name: `sales-${index}`, type: 'grid', data: { panels: [panel] }, options: { columns, legend: 'top' },
  }));
  const spec = { version: 1, locale: { decimal: ',', thousands: '.' }, charts };
  const drawn = render({ spec, return: ['svg'] }).body as any;
  expect(drawn.ok).toBe(true);
  expect(drawn.charts).toHaveLength(2);
  for (const { svg } of drawn.charts) {
    expect(svg).toContain('>1.345,6<');
    expect(svg).toContain('>1.545,7<');
  }
});

describe('football-field row without a range', () => {
  // A method without a range must not discard valid ranges or enter their scale, sorting and computed numbers.
  it('draws valid methods and names methods without ranges in a note', () => {
    const range = (low: number, high: number) => ({ number: (low + high) / 2, range: { low, high } });
    const spec = {
      type: 'bar',
      data: {
        categories: [{ id: 'a', label: 'Harbor method' }, { id: 'b', label: 'Cedar method' }, { id: 'c', label: 'Brook method' }, { id: 'd', label: 'Vale method' }],
        series: [
          { id: 'v', label: 'Value', values: [range(17, 23), 1e12, range(10, 14), null] },
          { id: 'ref', label: 'Reference', role: 'reference', values: [1, 2, 3, 4] },
        ],
      },
      options: { variant: 'football-field', currentValue: { value: 15, label: 'Current' }, title: 'Football field', unit: 'USD per share', sort: { categories: 'asc' } },
    };
    const drawn = render({ spec, return: ['svg', 'reading'] }).body as any;
    expect(drawn.ok).toBe(true);
    expect(drawn.warnings.filter((item: any) => item.code === 'football-field-method-without-range')).toHaveLength(2);
    expect(drawn.reading.notes).toContainEqual(expect.objectContaining({ kind: 'disclosure', inFrame: true, text: expect.stringContaining('Cedar method') }));
    const geometry = layoutResolvedRequest(resolveChartRequest(spec as never)) as any;
    expect(geometry.derived).toMatchObject({ totals: { a: 20, c: 12 }, order: ['c', 'a'], mean: 16 });
    expect(geometry.marks.rows.map((row: any) => row.id)).toEqual(['c', 'a']);
    expect(geometry.marks.ranges).toHaveLength(2);
    expect(geometry.a11y.titleCounts).toContainEqual(expect.objectContaining({ what: 'methods', n: 2 }));
    expect(spec.data.series[1]!.values).toEqual([1, 2, 3, 4]);
    const rows = [
      { method: 'Harbor', series: 'Value', value: range(17, 23) },
      { method: 'Cedar', series: 'Value', value: null },
    ];
    expect((render({ spec: { type: 'bar', options: spec.options }, rows, columns: { category: 'method', series: 'series', value: 'value' } }).body as any).ok).toBe(true);
    const refused = render({ spec: { ...spec, data: { ...spec.data, series: [{ id: 'v', values: [null, null, null, null] }] } } }).body as any;
    expect(refused.errors).toContainEqual(expect.objectContaining({ code: 'football-field-range-required' }));
    expect(refused.errors.find((item: any) => item.code === 'football-field-range-required').fix).toBeUndefined();
  });
});

const fixtureSpec = (type: string, id: string) => {
  const { data, options, annotations } = getFixtures(type).find((entry) => entry.id === id)!;
  return structuredClone({ type, data, options, ...(annotations ? { annotations } : {}) }) as any;
};

/** Render, apply the one advice's fix, render again at the same width: the chart draws and the advice is gone. */
function applyAdvice(spec: any, code: string, width?: number) {
  const first = render({ spec, ...(width ? { width } : {}) }).body as any;
  const advice = first.warnings.find((warning: any) => warning.code === code);
  expect(advice, code).toMatchObject({ severity: 'advice', docs: expect.stringContaining(`#${code}`) });
  const again = render({ spec: applyPatch(spec, advice.fix), ...(width ? { width } : {}) }).body as any;
  expect(again.ok, code).toBe(true);
  expect(again.warnings.map((warning: any) => warning.code)).not.toContain(code);
}

// Wrong or unworkable advice is the most frequent warning bug: each design rule's own fix must clear it.
describe('design advice fixes', () => {
  // An unsorted ranking: the sort fix must reorder the bars, not leave the advice standing.
  it('design-bar-sort', () => {
    const spec = fixtureSpec('bar', 'option-sign-color');
    delete spec.options.sort;
    applyAdvice(spec, 'design-bar-sort');
  });

  // Eighteen bars: the topN fix must fold the tail and still draw.
  it('design-bar-many', () => applyAdvice({
    type: 'bar',
    data: {
      categories: Array.from({ length: 18 }, (_, index) => ({ id: `c${index}`, label: `Market ${String.fromCharCode(65 + index)}` })),
      series: [{ id: 'revenue', label: 'Revenue', values: Array.from({ length: 18 }, (_, index) => 100 - index * 5) }],
    },
    options: { title: 'Market A leads revenue', unit: '€m' },
  }, 'design-bar-many'));

  // A legend over two plain lines: the end-label fix must still name both lines, at a width with room for them beside the twenty periods.
  it('design-line-direct-labels', () => applyAdvice(fixtureSpec('line', 'dense-20-categories-all-labels'), 'design-line-direct-labels', 800));

  // Every point of twenty periods labelled: dropping valueLabels must clear it.
  it('design-line-label-points', () => applyAdvice(fixtureSpec('line', 'dense-20-categories-all-labels'), 'design-line-label-points'));

  // A bridge that ends on a step: the appended total must draw as the closing bar.
  it('design-waterfall-closing-total', () => applyAdvice(fixtureSpec('waterfall', 'repeated-segment-key'), 'design-waterfall-closing-total'));

  // Rotated step names at 360 px under an authored vertical bridge: the horizontal bridge must draw at the same width.
  it('design-waterfall-horizontal', () => {
    const spec = fixtureSpec('waterfall', 'build-down');
    spec.options.variant = 'vertical';
    applyAdvice(spec, 'design-waterfall-horizontal', 360);
  });

  // A bridge whose names would rotate turns horizontal by itself; an authored vertical keeps its columns and its finding.
  it('turns a crowded bridge horizontal under the default variant', () => {
    const crowded = (spec: any) => (render({ spec, width: 360 }).body as any).warnings.map((warning: any) => warning.code).includes('category-labels-rotated');
    const spec = fixtureSpec('waterfall', 'build-down');
    delete spec.options.variant;
    expect(crowded(spec)).toBe(false);
    spec.options.variant = 'vertical';
    expect(crowded(spec)).toBe(true);
  });

  // The automatic turn must not draw less than the vertical bridge drew. Each case below once lost something on the turn:
  // pvm's net change label, an authored value axis title, and a value label that only the horizontal bridge hid.
  describe('the automatic horizontal turn keeps what the vertical bridge draws', () => {
    const laid = (type: string, id: string, size: object, patch: (spec: any) => void = () => {}) => {
      const fixture = getFixtures(type).find((entry) => entry.id === id)!;
      const spec = structuredClone({ data: fixture.data, options: { ...fixture.options, size } }) as any;
      patch(spec);
      return layoutResolvedRequest(resolveChartRequest({ type, data: spec.data, options: spec.options })) as any;
    };
    const printed = (geometry: any, prefix: string) => geometry.labels.filter((label: any) => !label.hidden && label.id.startsWith(prefix)).length;
    it('keeps the pvm net change label', () => {
      expect(printed(laid('pvm', 'segment-pvm-interaction-split', { width: 400, height: 540 }), 'net:')).toBe(1);
    });
    it('keeps an authored value axis title', () => {
      const geometry = laid('waterfall', 'torture-long-labels', { width: 480 }, (spec) => { spec.options.axisTitles = { primary: 'Amount in million euro' }; });
      expect(JSON.stringify(geometry.scene)).toContain('Amount in million euro');
    });
    it('does not hide a value label that the vertical bridge prints', () => {
      const hiddenIn = (variant?: string) => laid('waterfall', 'torture-long-labels', { width: 480, height: 430 }, (spec) => {
        spec.data.items[2].segments[0].value = { number: 11, priority: 1000 };
        if (variant) spec.options.variant = variant;
      }).labels.filter((label: any) => label.hidden).map((label: any) => label.id);
      expect(hiddenIn()).toEqual(hiddenIn('vertical'));
    });
  });

  const markets = ['Austria', 'Belgium', 'Croatia', 'Denmark', 'Estonia', 'Finland'].map((label) => ({ id: label.toLowerCase(), label }));
  const codes = (spec: unknown) => (render({ spec }).body as any).warnings.map((warning: any) => warning.code);

  // A spec without options: an add below the missing /options cannot apply, so the fix must build the parent.
  it('applies a fix to a spec without options', () => applyAdvice({
    type: 'bar', data: { categories: markets, series: [{ id: 'sales', label: 'Sales', values: [12, 40, 7, 33, 21, 18] }] },
  }, 'design-bar-sort'));

  // Ascending bars, such as rows from an ORDER BY, are not largest first: they still get the desc sort.
  it('advises a sort for ascending bars', () => {
    expect(codes({ type: 'bar', data: { categories: markets, series: [{ id: 'sales', label: 'Sales', values: [7, 12, 18, 21, 33, 40] }] }, options: { title: 'Finland sells most' } }))
      .toContain('design-bar-sort');
  });

  // Folding dated bars into Others would rank months by value: ordered categories get no topN advice.
  it('gives dated bars no bar-many advice', () => {
    const months = Array.from({ length: 20 }, (_, index) => ({ id: `m${index}`, label: `Period ${String.fromCharCode(65 + index)}`, date: `${2024 + Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, '0')}-01` }));
    expect(codes({ type: 'bar', data: { categories: months, series: [{ id: 'orders', label: 'Orders', values: months.map((_, index) => 50 + (index * 7) % 13) }] }, options: { title: 'Orders hold steady' } }))
      .not.toContain('design-bar-many');
  });

  // An authored topN that keeps 20 bars still draws 20: the advice must judge the drawn bars and change only n.
  it('advises a smaller topN.n when the authored topN keeps too many bars', () => {
    const many = Array.from({ length: 20 }, (_, index) => ({ id: `c${index}`, label: `Market ${String.fromCharCode(65 + index)}` }));
    const spec = { type: 'bar', data: { categories: many, series: [{ id: 'sales', label: 'Sales', values: many.map((_, index) => 100 - index * 4) }] },
      options: { title: 'Market A leads', topN: { n: 20, restLabel: 'All other' } } };
    const advice = (render({ spec }).body as any).warnings.find((warning: any) => warning.code === 'design-bar-many');
    expect(advice?.fix).toEqual([{ op: 'replace', path: '/options/topN/n', value: 10 }]);
    applyAdvice(spec, 'design-bar-many');
  });

  // Rows build data.items, so a patch on /data/items misses what the caller sent: the advice keeps its suggest and drops the fix.
  it('gives a rows-backed bridge no fix that targets generated items', () => {
    const body = render({
      spec: { type: 'waterfall', options: { title: 'Price lifts the margin' } },
      columns: { label: 'label', value: 'value', type: 'type' },
      rows: [{ label: 'Opening', value: 40, type: 'total' }, { label: 'Price', value: 7, type: 'delta' }, { label: 'Volume', value: -3, type: 'delta' }],
    }).body as any;
    const advice = body.warnings.find((warning: any) => warning.code === 'design-waterfall-closing-total');
    expect(advice.suggest).toContain('row');
    expect(advice.fix).toBeUndefined();
  });

  // A horizontal bridge drops annotations: a fix that raises a new warning is not advised.
  it('gives an annotated bridge no horizontal advice', () => {
    const spec = fixtureSpec('waterfall', 'build-down');
    spec.annotations = [{ kind: 'callout', at: 'ebit', text: 'EBIT holds' }];
    expect((render({ spec, width: 360 }).body as any).warnings.map((warning: any) => warning.code)).not.toContain('design-waterfall-horizontal');
  });

  // End names too long for the chart fall back to a key: the direct-label fix would not hold, so no advice.
  it('gives no direct-label advice where end names fall back to a key', () => {
    const names = ['Enterprise cloud infrastructure services', 'Consumer electronics and accessories', 'Professional services and consulting'];
    expect(codes({
      type: 'line',
      data: {
        categories: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'].map((label) => ({ id: label.toLowerCase(), label })),
        series: names.map((label, index) => ({ id: `s${index}`, label, values: [10, 12, 14, 13, 15, 17].map((value) => value + index * 3) })),
      },
      options: { title: 'Cloud grows fastest', unit: '€m', legend: 'top', seriesLabels: 'key' },
    })).not.toContain('design-line-direct-labels');
  });

  // --quiet and a repeated MCP render drop this advice, and its probe laid the chart out a second time for nothing.
  it('runs no direct-label probe for a caller that drops the advice', () => {
    const asked: string[] = [];
    const spec = { ...fixtureSpec('line', 'dense-20-categories-all-labels'), options: { legend: 'bottom', seriesLabels: 'key' } };
    const body = render({ spec, adviceRead: (code) => { asked.push(code); return false; } }).body as any;
    expect(asked).toContain('design-line-direct-labels');
    expect(body.warnings.map((warning: any) => warning.code)).not.toContain('design-line-direct-labels');
  });

  // A zoom of 5 periods prints 5 values: the advice must count the drawn periods, not the 20 source periods.
  it('gives a zoomed line with every point labelled no label-points advice', () => {
    const periods = Array.from({ length: 20 }, (_, index) => ({ id: `p${index}`, label: `Week ${index + 1}` }));
    expect(codes({
      type: 'line',
      data: { categories: periods, series: [{ id: 'orders', label: 'Orders', values: periods.map((_, index) => 50 + (index * 7) % 13) }] },
      options: { title: 'Orders hold steady', valueLabels: 'all', viewDomain: { x: ['p15', 'p19'] } },
    })).not.toContain('design-line-label-points');
  });
});

describe('a fix applied as stated leaves a spec that draws', () => {
  const refusal = (spec: any) => (render({ spec, format: 'svg' }).body as any).errors[0];

  // The patch removed the last reference band and left `referenceBands: []`, which a 100% composition refuses with no band to blame.
  it('drops the whole band list when every band is outside the 0..100 axis', () => {
    const base = fixtureSpec('line', 'stacked100-area-revenue-mix');
    for (const bands of [[{ id: 'a', label: 'A', low: 10, high: 150 }], [{ id: 'a', label: 'A', value: -5 }, { id: 'b', label: 'B', value: 120 }]]) {
      const spec = { ...base, options: { ...base.options, referenceBands: bands } };
      const error = refusal(spec);
      expect(error.code).toBe('reference-band-composition-domain');
      expect(error.fix).toEqual([{ op: 'remove', path: '/options/referenceBands' }]);
      expect(render({ spec: applyPatch(spec, error.fix), format: 'svg' }).body).toMatchObject({ ok: true });
    }
    // A band inside the axis stays, and several bad bands go from the last index down.
    const mixed = { ...base, options: { ...base.options, referenceBands: [{ id: 'a', label: 'A', value: 150 }, { id: 'b', label: 'B', value: 50 }, { id: 'c', label: 'C', value: -1 }] } };
    const fix = refusal(mixed).fix;
    expect(fix).toEqual([{ op: 'remove', path: '/options/referenceBands/2' }, { op: 'remove', path: '/options/referenceBands/0' }]);
    expect(applyPatch(mixed, fix).options.referenceBands).toEqual([{ id: 'b', label: 'B', value: 50 }]);
  });

  // With `log: "both"` the patch named only the first axis, and the other axis, also nonpositive, still refused.
  it('takes the log scale off every scatter axis that holds a nonpositive value', () => {
    const base = fixtureSpec('scatter', 'negative-quadrants');
    const spec = { ...base, options: { ...base.options, valueAxis: { ...base.options.valueAxis, log: 'both' } } };
    const error = refusal(spec);
    expect(error.code).toBe('log-nonpositive');
    expect(render({ spec: applyPatch(spec, error.fix), format: 'svg' }).body).toMatchObject({ ok: true });
  });

  // A cohort key that its variant never draws was refused twice: the schema refusal came first and had no fix, the layout refusal had one.
  it('gives the cohort key refusal that reaches the caller its remove patch', () => {
    const base = fixtureSpec('cohort', 'heatmap-weighted-total');
    const spec = { ...base, options: { ...base.options, variant: 'heatmap', columnOrder: ['periods'] } };
    const error = refusal(spec);
    expect(error.fix).toEqual([{ op: 'remove', path: '/options/columnOrder' }]);
    expect(render({ spec: applyPatch(spec, error.fix), format: 'svg' }).body).toMatchObject({ ok: true });
  });
});
