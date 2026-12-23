/**
 * Waterfall truth cases, kept red-capable.
 *
 * a pure-negative waterfall must not inherit an absolute `|| 1` domain
 * fallback — with it a -1e-13 delta rendered as a 0.5px sliver while +1e-13 filled
 * 90.9% of the plot, and the asymmetry reached both finite boundaries
 * (-MIN_VALUE, -MAX_VALUE). The generator sweep never rolls hi === 0 exactly,
 * so these are DIRECTED cases, not rolls (the sweep's universe was
 * mixed-sign traversals; real data includes pure-negative ones).
 *
 * duplicate item ids passed the schema, overwrote the level map, and
 * emitted duplicate scene identities. Refused at the schema now; the segment
 * surface is the in-file twin.
 */
import { describe, expect, it } from 'vitest';
import { render } from '../src/cli/render';
import { requireGeometry } from '../src/core/sizing';
import { z } from 'zod';
import '../src/core/charts';
import { getChartDefinition } from '../src/core/registry';
import { unscaledFormatLint } from '../src/core/formatSpec';
import { layoutResolvedRequest, resolveChartRequest } from '../src/index';
import { getFixtures } from '../src/fixtures';
import { resolvePaint } from '../src/core/svg/paint';
import { resolveTheme } from '../src/core/theme';
import type { Geometry } from '../src/core/types/scene';
import { accessibleDataTable } from '../src/core/a11y/accessibility';
import { interactionRecords } from '../src/core/a11y/records';

// colorblindSafe was refused on KPI, waterfall and pvm although all three paint a good/bad pair, and on every chart that paints none.
it('accepts colorblindSafe on every chart and swaps the good/bad paints of KPI, waterfall and pvm', () => {
  const layout = (spec: object, options: object) => {
    const result = layoutResolvedRequest(resolveChartRequest({ ...spec, options } as never));
    if (result.refused) throw new Error('colorblindSafe chart refused');
    return result;
  };
  const colorblind = (role: string) => expect.objectContaining({ theme: expect.objectContaining({ kind: 'colorblind', role }) });
  const theme = resolveTheme('standard');
  const options = { colorblindSafe: true };

  const kpi = layout({ type: 'kpi', data: { label: 'Revenue', value: 120, delta: { vs: 100, scenario: 'PY' } } }, options);
  const caret = kpi.scene.find(node => node.id === 'mark:delta:caret');
  if (caret?.t !== 'path' || !caret.fill) throw new Error('delta caret missing');
  expect(caret.fill).toEqual(colorblind('good'));
  expect(resolvePaint(caret.fill, theme)).toBe(theme.color.colorblind.good);
  const delta = kpi.scene.find(node => node.id === 'label:point:delta');
  expect(delta?.t === 'text' && delta.ink).toEqual(caret.fill);

  const bridge = { type: 'waterfall', data: { items: [
    { id: 'open', type: 'total', value: 100 }, { id: 'gain', value: 12 }, { id: 'loss', value: -8 }, { id: 'close', type: 'total' },
  ] } };
  for (const variant of ['vertical', 'horizontal']) {
    const drawn = layout(bridge, { ...options, variant, theme: { preset: 'standard', overrides: { marks: { bridge: 'sign' } } } });
    for (const [id, tone] of [['gain', 'good'], ['loss', 'bad']] as const) {
      const bar = drawn.scene.find(node => node.t === 'rect' && node.part === 'segment' && node.owner?.categoryId === id);
      if (bar?.t !== 'rect') throw new Error(`${id} step missing`);
      expect(bar.fill).toEqual(colorblind(`${tone}Fill`));
      const label = drawn.scene.find(node => node.id === `label:sum:${id}`);
      expect(label?.t === 'text' && label.ink).toEqual(colorblind(tone));
    }
  }
  const pvm = getFixtures('pvm')[0]!;
  const bridgePvm = layout({ type: 'pvm', data: pvm.data }, { ...pvm.options, ...options });
  expect(bridgePvm.scene.some(node => node.t === 'rect' && node.fill && 'theme' in node.fill && node.fill.theme?.kind === 'colorblind')).toBe(true);

  // A chart with no good/bad pair draws the same geometry with the flag.
  const line = { type: 'line', data: { categories: [{ id: 'a' }, { id: 'b' }], series: [{ id: 's', values: [3, 1] }] } };
  expect(layout(line, options).scene).toEqual(layout(line, {}).scene);
});

const def = getChartDefinition('waterfall')!;

function barRatio(value: number): number {
  const data = def.normalize({ items: [{ id: 'x', label: 'X', value }] });
  const geometry = def.layout(data as never, {} as never) as unknown as {
    plot: { h: number };
    marks: { bars: { rect: { h: number } }[] };
  };
  return geometry.marks.bars[0]!.rect.h / geometry.plot.h;
}

describe('pure-negative domain symmetry', () => {
  for (const magnitude of [1e-13, 1, 1e13]) {
    it(`|${magnitude}|: the lone negative delta occupies what its positive twin occupies`, () => {
      const positive = barRatio(magnitude);
      const negative = barRatio(-magnitude);
      expect(negative).toBeGreaterThan(0.5);
      expect(Math.abs(negative - positive)).toBeLessThanOrEqual(0.05);
    });
  }

  // The contract now ends at ±1e15 (MAGNITUDE_CEILING): values beyond it are refused at the schema with a rescale-your-
  // unit message, which prevents span overflow for every contract
  // path. The denormal
  // floor remains a layout property worth pinning.
  it(`denormal floor -${Number.MIN_VALUE}: the bar is a bar, not a sliver`, () => {
    expect(barRatio(-Number.MIN_VALUE)).toBeGreaterThan(0.4);
  });

  for (const oversized of [1e15 + 1e3, -8.9e307, Number.MAX_VALUE]) {
    it(`magnitude ${oversized} is refused at the schema, naming the rescale fix`, () => {
      const parsed = def.dataSchema.safeParse({
        items: [{ id: 'x', label: 'X', value: oversized }],
      });
      expect(parsed.success).toBe(false);
      if (parsed.success) return;
      expect(
        parsed.error.issues.some((entry) =>
          entry.message.includes('exceeds the supported magnitude of 1e15'),
        ),
      ).toBe(true);
    });
  }

  it('the ceiling itself stays accepted — the class boundary', () => {
    expect(
      def.dataSchema.safeParse({ items: [{ id: 'x', label: 'X', value: 1e15 }] }).success,
    ).toBe(true);
  });
});

describe('the CAGR end drop leg is never a stub', () => {
  it('a closing-heavy bridge keeps at least 16px of end leg', () => {
    const data = def.normalize({
      items: [
        { id: 'open', label: 'Open', type: 'total', value: 135, date: '2020-12-31' },
        { id: 'lift', label: 'Lift', value: 25 },
        { id: 'close', label: 'Close', type: 'total', date: '2024-12-31' },
      ],
    });
    const geometry = def.layout(data as never, {
      annotations: [{ kind: 'cagr' }],
    } as never) as unknown as {
      scene: { part?: string; owner?: { annotationId?: string }; d?: string }[];
    };
    const arm = geometry.scene.find(
      (node) => node.part === 'arm' && node.owner?.annotationId !== undefined,
    );
    expect(arm?.d).toBeDefined();
    const numbers = arm!.d!.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
    // d = M x0 y0 L x0 armY L x1 armY L x1 endLegY
    const armYValue = numbers[3]!;
    const endLegY = numbers[7]!;
    expect(endLegY - armYValue).toBeGreaterThanOrEqual(15.5);
  });
});

describe('duplicate ids are refused, not overwritten', () => {
  it('duplicate item ids fail the data schema, naming id and position', () => {
    const parsed = def.dataSchema.safeParse({
      items: [
        { id: 'same', label: 'First', value: 7 },
        { id: 'same', label: 'Second', value: 8 },
      ],
    });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    const issue = parsed.error.issues.find((entry) =>
      entry.message.includes("duplicate waterfall item id 'same'"),
    );
    expect(issue?.path).toEqual(['items', 1, 'id']);
  });

  it('duplicate segment ids within one item fail too — the twin surface', () => {
    const parsed = def.dataSchema.safeParse({
      items: [
        {
          id: 'volume',
          label: 'Volume',
          segments: [
            { id: 'b2b', value: 3 },
            { id: 'b2b', value: 4 },
          ],
        },
      ],
    });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(
      parsed.error.issues.some((entry) =>
        entry.message.includes("duplicate segment id 'b2b' in item 'volume'"),
      ),
    ).toBe(true);
  });

  it("colon-composed identity collision is refused — item 'a:b'+seg 'c' vs item 'a'+seg 'b:c' ", () => {
    const parsed = def.dataSchema.safeParse({
      items: [
        { id: 'a:b', label: 'One', segments: [{ id: 'c', value: 1 }] },
        { id: 'a', label: 'Two', segments: [{ id: 'b:c', value: 2 }] },
      ],
    });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(
      parsed.error.issues.some((entry) =>
        entry.message.includes("compose the same scene identity 'a:b:c'"),
      ),
    ).toBe(true);
  });

  it("a plain item occupies its ':__value' slot — segment '__value' under a twin path collides", () => {
    const parsed = def.dataSchema.safeParse({
      items: [
        { id: 'a', label: 'Plain', value: 5 },
        { id: 'a:__value', label: 'Sneaky', value: 3 },
      ],
    });
    // distinct plain items compose distinct keys — accepted…
    expect(parsed.success).toBe(true);
    const collision = def.dataSchema.safeParse({
      items: [
        { id: 'a', label: 'Plain', value: 5 },
        { id: 'x', label: 'Host', segments: [{ id: 'y', value: 1 }] },
        { id: 'x:y', label: 'Twin path', value: 2 },
      ],
    });
    // …and 'x'+seg 'y' vs plain 'x:y' (key 'x:y:__value') stay distinct too:
    // the guard refuses only genuinely identical composed identities.
    expect(collision.success).toBe(true);
  });

  it('colon ids WITHOUT collision stay accepted — the documented contract is not narrowed', () => {
    const parsed = def.dataSchema.safeParse({
      items: [
        { id: 'fy:21', label: 'FY21', type: 'total', value: 10 },
        { id: 'price:effect', label: 'Price', value: 2 },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it('distinct ids with duplicate values stay accepted — the class boundary', () => {
    const parsed = def.dataSchema.safeParse({
      items: [
        { id: 'a', label: 'Same', value: 7 },
        { id: 'b', label: 'Same', value: 7 },
      ],
    });
    expect(parsed.success).toBe(true);
  });

});

describe('an opening total without a value', () => {
  it('is derived backward across plain deltas, and refused when it cannot be', () => {
    const run = (end: number | undefined) => def.layout(def.normalize({ items: [
      { id: 'start', type: 'total' }, { id: 'price', value: 20 }, { id: 'cost', value: -5 },
      { id: 'end', type: 'total', ...(end === undefined ? {} : { value: end }) },
    ] }) as never, {} as never) as unknown as { derived: { totals: Record<string, number> }; warnings: { code: string; severity: string }[] };
    expect(run(115).derived.totals.start).toBe(100);
    expect(run(undefined).warnings).toContainEqual(expect.objectContaining({ code: 'waterfall-opening-missing', severity: 'error' }));
  });
});

// A total's segments were dropped without a word: the bar drew solid, and an opening total with segments and no value was refused.
it('stacks the authored segments of a total, opens at their sum and draws a total whose segments miss its level as one bar', () => {
  const run = (south: number) => {
    const request = resolveChartRequest({ type: 'waterfall', data: { items: [
      { id: 'open', type: 'total', segments: [{ id: 'n', label: 'North', value: 30 }, { id: 's', label: 'South', value: 20 }] },
      { id: 'step', value: 2 },
      { id: 'close', type: 'total', segments: [{ id: 'n', label: 'North', value: 33 }, { id: 's', label: 'South', value: south }] },
    ] }, options: { size: { width: 640, height: 360 } } } as never);
    const geometry = requireGeometry(layoutResolvedRequest(request)) as Geometry<{ bars: { id: string; segments: { id: string }[] }[] }, { totals: Record<string, number> }>;
    const cards = interactionRecords({ request, geometry, scope: request.scope, claims: [] } as never).map((record) => record.value.raw);
    return { geometry, cards };
  };
  const { geometry, cards } = run(19);
  expect(geometry.derived.totals.open).toBe(50);
  expect(geometry.marks.bars.map((bar) => bar.segments.map((segment) => segment.id))).toEqual([['n', 's'], ['__value'], ['n', 's']]);
  expect(geometry.labels.filter((label) => label.id.startsWith('segment:close:') && !label.hidden).map((label) => label.text)).toEqual(['33', '19']);
  expect(cards).toEqual([30, 20, 2, 33, 19]);
  const off = run(18).geometry;
  expect(off.marks.bars.at(-1)!.segments.map((segment) => segment.id)).toEqual(['__total']);
  expect(off.warnings.filter((warning) => warning.code === 'derived-mismatch').map((warning) => warning.owner?.categoryId)).toEqual(['close']);
});

describe('a subtotal with toBaseline', () => {
  // The subtotal printed the running balance and ignored toBaseline, so a block subtotal (a free cash flow over several steps) showed the cash balance.
  it('prints the steps since the last baseline, skips its connector and leaves the balance to the next step', () => {
    const geometry = def.layout(def.normalize({ items: [
      { id: 'open', type: 'total', value: 100 }, { id: 'a', value: 40 }, { id: 'b', value: -10 }, { id: 'c', value: -35 },
      { id: 'fcf', type: 'subtotal', toBaseline: true }, { id: 'd', value: -20 }, { id: 'end', type: 'total', value: 75 },
    ] }) as never, {} as never) as unknown as Geometry<{ connectors: { from: string; to: string }[] }, {
      totals: Record<string, number>; levels: Record<string, { start: number; end: number }>;
      totalBasis: Record<string, { inputs: { ref: string }[] }>;
    }>;
    const { totals, levels, totalBasis } = geometry.derived;
    expect([totals.fcf, levels.fcf!.start, levels.d!.start, totals.end]).toEqual([-5, 0, 95, 75]);
    expect(totalBasis.fcf!.inputs.map((input) => input.ref)).toEqual(['a', 'b', 'c']);
    expect(geometry.marks.connectors.filter((c) => c.from === 'c' || c.to === 'fcf' || c.from === 'fcf')).toEqual([{ from: 'c', to: 'd', nodeId: 'connector:c:d' }]);
  });
});

describe('a subtotal with toBaseline beside checks, hidden breaks and segments', () => {
  type G = Geometry<{ connectors: { from: string; to: string }[] }, { totals: Record<string, number>; levels: Record<string, { start: number; end: number }> }>;
  const run = (data: object) => def.layout(def.normalize(data) as never, {} as never) as unknown as G;
  const codes = (g: G) => g.warnings.filter((w) => ['check-value-rounded', 'derived-mismatch'].includes(w.code)).map((w) => w.code);

  // A baseline subtotal's check value is its block sum, so the backward opening read it as a running balance and drew 0 and 10 for 100 and 110.
  it('solves an omitted opening past it, not from its block sum', () => {
    const g = run({ items: [{ id: 'o', type: 'total' }, { id: 'a', value: 10 }, { id: 's', type: 'subtotal', toBaseline: true, value: 10 }, { id: 'e', type: 'total', value: 110 }] });
    expect([g.derived.totals.o, g.derived.totals.s, g.derived.totals.e]).toEqual([100, 10, 110]);
  });

  // The default connector skipped a baseline subtotal that carries a hidden break, and drew a line into a step that starts a new sum at zero.
  it('draws no connector across its hidden break', () => {
    const g = run({
      items: [{ id: 'o', type: 'total', value: 100 }, { id: 'a', value: 10 }, { id: 's', type: 'subtotal', toBaseline: true }, { id: 'b', value: 5 }],
      connectors: [{ from: 's', to: 'b', hidden: true }],
    });
    expect([g.derived.levels.b!.start, g.marks.connectors.filter((c) => c.to === 'b')]).toEqual([0, []]);
  });

  // The block's steps were checked as their summed values, so segments of 0.25 and 0.75 gave a tolerance of 0.5 and a check of 1.4 passed as rounding.
  it('checks its value against the authored segments of the block', () => {
    const g = run({ items: [{ id: 'o', type: 'total', value: 0 }, { id: 'a', segments: [{ id: 'x', value: 0.25 }, { id: 'y', value: 0.75 }] }, { id: 's', type: 'subtotal', toBaseline: true, value: 1.4 }] });
    expect(codes(g)).toEqual(['derived-mismatch']);
  });
});

describe('an authored scale word', () => {
  const fixture = getFixtures('waterfall').find((candidate) => candidate.id === 'automatic-axis-break')!;
  const valueTexts = (format: string) => {
    const options = { ...fixture.options, format };
    const geometry = def.layout(def.normalize(structuredClone(fixture.data)) as never, options as never) as unknown as Geometry<object, object>;
    return geometry.labels.filter((label) => /^(sum|total):/.test(label.id)).map((label) => label.text).sort();
  };

  // Decided per label, -20 left the thousands, and then every label took two decimals: each label prints as the example reads, in its scale word.
  it.each([
    ['1.2k', ['+0.1k', '0.0k', '1.0k', '1.0k']],
    ['1,234k', ['0k', '0k', '1k', '1k']],
    ['1.23k', ['+0.05k', '1.00k', '1.03k', '−0.02k']],
  ])('prints every value of %s in its scale word and decimals', (format, texts) => {
    expect(valueTexts(format)).toEqual([...texts].sort());
  });

  // The warning named a 0.0k the chart never drew: it names the zero the chart draws and an example that shows the value.
  it('says what the chart prints in place of a hidden value', () => {
    const [warning] = unscaledFormatLint({ ...fixture.options, format: '1.2k' }, fixture.data);
    expect([warning?.code, warning?.message, (warning?.fix?.[0] as { value?: unknown } | undefined)?.value]).toEqual(['format-hides-values', "format '1.2k' prints the nonzero value -20 as 0.0k", '1.12k']);
  });
});

describe('two cases in one bridge', () => {
  it('runs each case its own levels side by side in every step, keys the cases and draws no connectors', () => {
    const waterfall = getChartDefinition('waterfall')!;
    const fixture = getFixtures('waterfall').find((candidate) => candidate.id === 'two-case-budget-bridge')!;
    const geometry = waterfall.layout(waterfall.normalize(structuredClone(fixture.data)), { ...fixture.options }) as Geometry<{ bars: { id: string }[]; connectors: unknown[] }, { totals: Record<string, number> }>;
    expect([
      geometry.derived.totals['fy26:conservative'],
      geometry.derived.totals['fy26:aggressive'],
      geometry.marks.bars.length,
      geometry.marks.connectors.length,
      geometry.legend?.items.map((item) => item.id),
    ]).toEqual([127, 150, 12, 0, ['conservative', 'aggressive']]);
  });

  const caseLayout = (data: unknown, options: Record<string, unknown>) => {
    const waterfall = getChartDefinition('waterfall')!;
    return waterfall.layout(waterfall.normalize(structuredClone(data) as never), options as never) as Geometry<{ bars: { id: string; rect: { x: number; y: number; w: number; h: number } }[] }, object>;
  };
  const valueOf = (geometry: ReturnType<typeof caseLayout>, barId: string) =>
    geometry.labels.find((label) => label.id === `sum:${barId}` || label.id === `total:${barId}`)!;

  // A value at its bar's inner edge read as the neighbouring case's number: +8 stood at the right edge of its bar.
  it('centres each value on its own column', () => {
    const fixture = getFixtures('waterfall').find((candidate) => candidate.id === 'two-case-budget-bridge')!;
    const geometry = caseLayout(fixture.data, { ...fixture.options });
    const offCentre = geometry.marks.bars.filter((bar) => {
      const { rect } = valueOf(geometry, bar.id);
      return Math.abs(rect.x + rect.w / 2 - (bar.rect.x + bar.rect.w / 2)) > 0.5;
    });
    expect(offCentre.map((bar) => bar.id)).toEqual([]);
  });

  // Two equal totals closer than the series value gap read as one number, and neither may drop for it.
  it('keeps crowded equal totals apart at their bars\' inner edges', () => {
    const geometry = caseLayout({
      cases: [{ id: 'a' }, { id: 'b' }],
      items: [{ id: 'open', type: 'total', values: [12000, 12000] }, { id: 'step', values: [800, 1800] }, { id: 'mid', values: [500, 1400] }, { id: 'end', type: 'total' }],
    }, { size: { width: 400, height: 225 } });
    const [a, b] = [valueOf(geometry, 'open:a'), valueOf(geometry, 'open:b')];
    expect([a.hidden, b.hidden, b.rect.x - (a.rect.x + a.rect.w) >= 6]).toEqual([undefined, undefined, true]);
  });

  // A centred +18, wider than its bar, hung over +8's seat, and the case's whole value row thinned to every other value.
  it('keeps every value of a narrow bridge whose centred values would touch', () => {
    const fixture = getFixtures('waterfall').find((candidate) => candidate.id === 'two-case-budget-bridge')!;
    const request = resolveChartRequest({ type: 'waterfall', data: fixture.data, options: { ...fixture.options, size: { width: 320, height: 477 } } } as never);
    const geometry = caseLayout(request.data, request.options as Record<string, unknown>);
    expect(geometry.marks.bars.filter((bar) => valueOf(geometry, bar.id).hidden !== undefined).map((bar) => bar.id)).toEqual([]);
  });

  // The horizontal form looked a label's bar up by step id, so case values floated, overprinted other bars or fell to the notes.
  it('seats each value of the bars form just past the end of its own bar, in its row', () => {
    const fixture = getFixtures('waterfall').find((candidate) => candidate.id === 'two-case-budget-bars')!;
    const geometry = caseLayout(fixture.data, { ...fixture.options });
    const misplaced = geometry.marks.bars.filter((bar) => {
      const label = valueOf(geometry, bar.id);
      return label.hidden !== undefined || Math.abs(label.rect.x - (bar.rect.x + bar.rect.w + 8)) > 0.5
        || Math.abs(label.rect.y + label.rect.h / 2 - (bar.rect.y + bar.rect.h / 2)) > 0.5;
    });
    expect(misplaced.map((bar) => bar.id)).toEqual([]);
  });

  // The value ink of the bars form looked the direction up by step id too, so a fall under lowerIsBetter read as bad.
  it('reads a case step\'s direction in the bars form', () => {
    const geometry = caseLayout({
      cases: [{ id: 'a' }, { id: 'b' }],
      items: [{ id: 'open', type: 'total', values: [10, 10] }, { id: 'cost', direction: 'lowerIsBetter', values: [-2, -3] }, { id: 'end', type: 'total' }],
    }, { variant: 'horizontal', theme: { preset: 'standard', overrides: { marks: { bridge: 'sign' } } } });
    expect(valueOf(geometry, 'cost:a').ink).toEqual({ token: 'good' });
  });

  it('refuses a case bridge whose step gives the wrong number of values', () => {
    const waterfall = getChartDefinition('waterfall')!;
    const parsed = waterfall.dataSchema.safeParse({
      cases: [{ id: 'a' }, { id: 'b' }],
      items: [{ id: 'start', type: 'total', values: [10, 10] }, { id: 'step', values: [2] }, { id: 'end', type: 'total' }],
    });
    expect(parsed.success ? '' : parsed.error.issues.map((issue) => issue.message).join('; ')).toMatch(/needs 2 values, one per case/);
  });

  it("derives each case's blank opening backward from that case's closing total", () => {
    const waterfall = getChartDefinition('waterfall')!;
    const geometry = waterfall.layout(waterfall.normalize({
      cases: [{ id: 'a' }, { id: 'b' }],
      items: [{ id: 'start', type: 'total' }, { id: 'step', values: [2, 3] }, { id: 'end', type: 'total', values: [12, 16] }],
    }), {} as never) as Geometry<object, { totals: Record<string, number> }>;
    expect([geometry.derived.totals['start:a'], geometry.derived.totals['start:b']]).toEqual([10, 13]);
  });

  it("refuses a colon in a case id, which would let item 'a' in case 'b:c' and item 'a:b' in case 'c' share a bar id", () => {
    const waterfall = getChartDefinition('waterfall')!;
    expect(() => waterfall.layout(waterfall.normalize({
      cases: [{ id: 'b:c' }, { id: 'c' }],
      items: [{ id: 'a', type: 'total', values: [1, 1] }, { id: 'a:b', values: [2, 3] }],
    }), {} as never)).toThrow(expect.objectContaining({ code: 'waterfall-case-id-colon' }));
  });
});

// stacked in one column, +25 overpainted -33 and the part left showing read -8.
describe('mixed-sign segments draw in sequence', () => {
  it('each part has its own block beside the other, and the step prints its value as the net', () => {
    const fixture = getFixtures('waterfall').find((entry) => entry.id === 'mixed-sign-segments')!;
    const geometry = def.layout(def.normalize(fixture.data) as never, (fixture.options ?? {}) as never) as unknown as Geometry<{ bars: { id: string; segments: { rect: { x: number; w: number } }[] }[] }, object>;
    const [up, down] = geometry.marks.bars.find((bar) => bar.id === 'net')!.segments;
    expect([up!.rect.x + up!.rect.w <= down!.rect.x, geometry.labels.find((label) => label.id === 'sum:net')?.text]).toEqual([true, 'net −8']);
  });
});

// The bars form seated a segment's value on the whole bar, so a total of three segments printed one value in the wrong segment and sent the rest to the notes.
describe('segment values of the bars form', () => {
  it('print each value inside its own segment, and none goes to the notes', () => {
    const fixture = getFixtures('waterfall').find((entry) => entry.id === 'interview-status-buildup')!;
    const geometry = def.layout(def.normalize(fixture.data) as never, { ...fixture.options, variant: 'horizontal' } as never) as unknown as Geometry<{ bars: { id: string; segments: { id: string; rect: { x: number; w: number } }[] }[] }, object>;
    const misplaced = geometry.marks.bars.flatMap((bar) => bar.segments.map((segment) => ({ bar, segment })))
      .filter(({ bar, segment }) => {
        const label = geometry.labels.find((entry) => entry.id === `segment:${bar.id}:${segment.id}`);
        return label !== undefined && (label.hidden !== undefined || label.rect.x < segment.rect.x || label.rect.x + label.rect.w > segment.rect.x + segment.rect.w);
      })
      .map(({ bar, segment }) => `${bar.id}:${segment.id}`);
    expect(misplaced).toEqual([]);
  });
});

describe('a check value off by its inputs\' rounding agrees', () => {
  // Large totals and segment checks must disclose integer gaps without treating decimal addition noise as a gap.
  it('discloses large exact gaps with a binary rounding bound for decimal sums', () => {
    const checks = (items: object[]) => (def.layout(def.normalize({ items }) as never, {} as never) as Geometry)
      .warnings.filter(warning => ['check-value-rounded', 'derived-mismatch'].includes(warning.code)).map(warning => warning.code);
    for (const magnitude of [1e12, 1e15 - 2]) {
      for (const gap of [0, 1, 2]) {
        const expected = gap === 0 ? [] : [gap === 1 ? 'check-value-rounded' : 'derived-mismatch'];
        expect(checks([{ id: 's', type: 'total', value: magnitude }, { id: 'a', value: 0 }, { id: 'e', type: 'total', value: magnitude + gap }])).toEqual(expected);
        expect(checks([{ id: 'a', value: magnitude + gap, segments: [{ id: 'x', value: magnitude }, { id: 'y', value: 0 }] }])).toEqual(expected);
      }
    }
    expect(checks([{ id: 's', type: 'total', value: 1e12 + 0.25 }, { id: 'a', value: 0 }, { id: 'e', type: 'total', value: 1e12 + 0.75 }])).toEqual(['derived-mismatch']);
    expect(checks([{ id: 'a', value: 0.1 }, { id: 'b', value: 0.2 }, { id: 'e', type: 'total', value: 0.3 }])).toEqual([]);
    // fractions added to an integer near 1e15 round away, so the float sum stays an integer that is not the exact sum.
    const fractions = [{ id: 's', type: 'total', value: 999999999999990 }, ...Array.from({ length: 40 }, (_, i) => ({ id: `d${i}`, value: 0.025 }))];
    expect(checks([...fractions, { id: 'e', type: 'total', value: 999999999999991 }])).not.toContain('derived-mismatch');
    // the bridge drew the float running sum 999999999999990; it draws the exact sum.
    expect((def.layout(def.normalize({ items: [...fractions, { id: 'e', type: 'total' }] }) as never, {} as never) as Geometry<object, { totals: Record<string, number> }>).derived.totals.e).toBe(999999999999991);
    // the segment sum added plainly, missed the exact total by 0.1 and drew the closing total as one bar.
    const segmented = def.layout(def.normalize({ items: [
      { id: 'a', segments: [{ id: 'x', value: 999999999999990 }, { id: 'y', value: 0.05 }, { id: 'z', value: 0.05 }] },
      { id: 'e', type: 'total' },
    ] }) as never, {} as never) as unknown as Geometry<{ bars: { id: string; segments: unknown[] }[] }, object>;
    expect(segmented.marks.bars.find((bar) => bar.id === 'e')!.segments).toHaveLength(3);
    // at 1.5e15 the step-order total and the segment sum differ by one float step (0.25), and the mid total drew as one bar.
    const large = def.layout(def.normalize({ items: [
      { id: 'a', segments: [{ id: 'x', value: 5e14 }, { id: 'y', value: -0.025 }, { id: 'z', value: 0.1 }] },
      { id: 'b', segments: [{ id: 'x', value: 1e15 }, { id: 'y', value: 0.075 }, { id: 'z', value: -0.025 }] },
      { id: 's', type: 'total' },
      { id: 'c', segments: [{ id: 'y', value: 0.075 }, { id: 'z', value: -0.025 }] },
      { id: 'e', type: 'total' },
    ] }) as never, {} as never) as unknown as Geometry<{ bars: { id: string; segments: unknown[] }[] }, object>;
    expect(large.marks.bars.filter((bar) => bar.id === 's' || bar.id === 'e').map((bar) => bar.segments.length)).toEqual([3, 3]);
  });

  it('allows half a unit of the finest decimal per summand, prints at that precision, and still flags a real mismatch', () => {
    const mismatches = (items: object[]) => (def.layout(def.normalize({ items }) as never, {} as never) as unknown as { warnings: { code: string; message: string }[] })
      .warnings.filter((warning) => warning.code === 'derived-mismatch').map((warning) => warning.message);
    const six = (end: number) => [{ id: 'a', value: 4.127116 }, { id: 'b', value: 6.127116 }, { id: 'end', type: 'total', value: end }];
    expect(mismatches(six(10.254231))).toEqual([]);
    const two = (end: number) => [{ id: 'open', type: 'total', value: 10 }, { id: 'a', value: 1.01 }, { id: 'b', value: 1 }, { id: 'end', type: 'total', value: end }];
    expect(mismatches(two(12))).toEqual([]);
    expect(mismatches(two(12.5))).toEqual(["total 'end': supplied 12.50 ≠ computed 12.01 — computed wins"]);
    expect(mismatches(six(10.25))).toEqual(["total 'end': supplied 10.250000 ≠ computed 10.254232 — computed wins"]);
  });

  // An authored end total inside the rounding slack vanished: 101 drew, and the authored 102 was named nowhere.
  it('discloses a check value inside the rounding slack with both numbers', () => {
    const geometry = def.layout(def.normalize({ items: [
      { id: 's', type: 'total', value: 50 }, { id: 'a', value: 12 }, { id: 'b', value: 23 }, { id: 'c', value: -8 }, { id: 'd', value: 24 },
      { id: 'e', label: 'End', type: 'total', value: 102 },
    ] }) as never, {} as never) as unknown as { warnings: { code: string; message: string }[] };
    expect(geometry.warnings.filter((warning) => warning.code === 'derived-mismatch')).toEqual([]);
    expect(geometry.warnings.filter((warning) => warning.code === 'check-value-rounded').map((warning) => warning.message)).toEqual([
      "total 'e': supplied 102 differs from the computed 101 by less than its inputs' rounding; the computed 101 is drawn and a note names both",
    ]);
    expect(JSON.stringify(geometry)).toContain('End is drawn at 101, the sum of its steps; the data states 102');
    const rounded = (items: object[]) => (def.layout(def.normalize({ items }) as never, {} as never) as unknown as { warnings: { code: string }[] })
      .warnings.filter((warning) => warning.code === 'check-value-rounded').length;
    // A one-unit gap at 1e9 is not float noise; 0.1 + 0.2 against 0.3 is.
    expect(rounded([{ id: 's', type: 'total', value: 1_000_000_000 }, { id: 'a', value: 0 }, { id: 'e', type: 'total', value: 1_000_000_001 }])).toBe(1);
    expect(rounded([{ id: 'a', value: 0.1 }, { id: 'b', value: 0.2 }, { id: 'e', type: 'total', value: 0.3 }])).toBe(0);
  });

  it('takes the precision from the numbers each check sums, not from an unrelated precise step', () => {
    const mismatches = (items: object[]) => (def.layout(def.normalize({ items }) as never, {} as never) as unknown as { warnings: { code: string; message: string }[] })
      .warnings.filter((warning) => warning.code === 'derived-mismatch').map((warning) => warning.message);
    expect(mismatches([
      { id: 'open', type: 'total', value: 10 },
      { id: 'a', value: 1.4 },
      { id: 'sub', type: 'subtotal', value: 11.5 },
      { id: 'mix', value: 11.5, segments: [{ id: 'x', value: 10 }, { id: 'y', value: 1.4 }] },
      { id: 'b', value: 0.123456 },
    ])).toEqual([]);
  });
});

describe('step notes on a broken value axis', () => {
  // The break leaves 12 px over the top bar, so the far seats that lead a note back to its step
  // fall under the key, and both notes stack at a free spot with a stub or no leader.
  it('seats each note on a seat that leads back to its step', () => {
    const data = def.normalize({
      items: [
        { id: 'start', label: 'Unit cost FY25', type: 'total', value: 14.2 },
        { id: 'e0', label: 'Raw materials', value: -0.6, direction: 'lowerIsBetter' },
        { id: 'e1', label: 'Scrap', value: -0.4, direction: 'lowerIsBetter' },
        { id: 'e2', label: 'Energy', value: 0.1, direction: 'lowerIsBetter' },
        { id: 'e3', label: 'Labour', value: -0.1, direction: 'lowerIsBetter' },
        { id: 'e4', label: 'Freight', value: 0.2, direction: 'lowerIsBetter' },
        { id: 'end', label: 'Unit cost FY26', type: 'total', value: 13.4 },
      ],
    });
    const geometry = def.layout(data as never, {
      size: { width: 480, height: 405 },
      theme: 'studio',
      title: 'Cost per unit falls EUR 0.8 on procurement and scrap reduction',
      subtitle: { measure: 'Unit cost' },
      unit: 'EUR/unit',
      format: '1.00',
      source: 'Plant controlling, FY26 vs FY25',
      valueAxis: { break: 'auto' },
      annotations: [
        { kind: 'note', at: { categoryId: 'e0' }, text: 'New supplier contract' },
        { kind: 'note', at: { categoryId: 'e1' }, text: 'Line 3 yield programme' },
      ],
    } as never) as unknown as { labels: { id: string; slot?: string; leader?: unknown }[] };
    const notes = geometry.labels.filter((label) => label.id.startsWith('annotation:'));
    expect(notes).toHaveLength(2);
    for (const note of notes) {
      expect(note.slot).not.toBe('freeSpot');
      expect(note.leader).toBeDefined();
    }
  });

  // The band growth on a small unbroken chart shrank the plot until the second note was hidden
  // for a collision, where the first pass drew both. A grown pass that hides a note is dropped.
  it('keeps every note drawn on a small chart without a break', () => {
    const data = def.normalize({
      items: [
        { id: 'start', label: 'Start', type: 'total', value: 1000 },
        { id: 'e0', label: 'Step 0', value: -100 },
        { id: 'e1', label: 'Step 1', value: 50 },
        { id: 'e2', label: 'Step 2', value: -30 },
        { id: 'e3', label: 'Step 3', value: 20 },
        { id: 'end', label: 'End', type: 'total', value: 940 },
      ],
    });
    const geometry = def.layout(data as never, {
      size: { width: 320, height: 300 },
      theme: 'studio',
      title: 'Title here for the chart',
      unit: 'EUR',
      source: 'Src',
      annotations: [
        { kind: 'note', at: { categoryId: 'e0' }, text: 'New supplier contract' },
        { kind: 'note', at: { categoryId: 'e1' }, text: 'Line 3 yield programme' },
      ],
    } as never) as unknown as { labels: { id: string; hidden?: string }[] };
    const notes = geometry.labels.filter((label) => label.id.startsWith('annotation:'));
    expect(notes).toHaveLength(2);
    expect(notes.filter((note) => note.hidden)).toEqual([]);
  });
});

// A caller reads the variant option text before rendering, and the text must say a horizontal bridge draws no annotations.
describe('waterfall variant option text', () => {
  it('names the horizontal annotation limit and its warning code', () => {
    const json = z.toJSONSchema(def.optionsSchema as never, { io: 'input' }) as unknown as {
      properties: { variant: { description: string } };
    };
    const text = json.properties.variant.description;
    expect(text).toContain('option-ignored');
    expect(text).toContain('no annotations');
  });
});

// An explicit horizontal waterfall can omit an expected axis title, and dropping the key would change its SVG IDs.
it('warns once about an axis title on the horizontal variant and keeps the key in the SVG ID hash', () => {
  const data = { items: [
    { id: 'start', label: 'Start', value: 10, type: 'total' },
    { id: 'price', label: 'Price', value: 5 },
    { id: 'end', label: 'End', value: 15, type: 'total' },
  ] };
  const axisTitles = { primary: 'Revenue, EUR m' };
  const draw = (variant?: string, withTitle = true) => render({
    spec: { type: 'waterfall', data, options: { title: 'Revenue grew', variant, ...(withTitle ? { axisTitles } : {}) } }, return: ['svg'],
  }).body;
  const ignored = (body: ReturnType<typeof draw>) => (body.warnings as { code: string }[]).filter(warning => warning.code === 'option-ignored');
  const horizontal = draw('horizontal');
  expect(horizontal.ok).toBe(true);
  expect(ignored(horizontal)).toMatchObject([{ severity: 'warn', path: '/options/axisTitles' }]);
  const svgId = (body: ReturnType<typeof draw>) => /aria-describedby="([^"]+)"/.exec(String(body.svg))?.[1];
  expect(svgId(horizontal)).toBeDefined();
  expect(svgId(horizontal)).not.toBe(svgId(draw('horizontal', false)));
  expect(horizontal.svg).not.toContain(axisTitles.primary);
  expect(ignored(draw())).toEqual([]);
  const vertical = draw('vertical');
  expect(ignored(vertical)).toEqual([]);
  expect(vertical.svg).toContain(axisTitles.primary);
});

// An 'auto' break that finds no break cut the whole-axis plot allowance, so the chart drew 100 px shorter than with break false.
describe('waterfall automatic break with none found', () => {
  it('keeps the height of a whole-axis bridge', () => {
    const fixture = getFixtures('waterfall').find((candidate) => candidate.id === 'build-down')!;
    const heightWith = (valueAxis: object) => layoutResolvedRequest(resolveChartRequest({
      type: 'waterfall', data: fixture.data, options: { ...fixture.options, size: { width: 720 }, valueAxis },
    } as never)).size.height;
    expect(heightWith({ break: 'auto' })).toBe(heightWith({ break: false }));
  });
});

// colorblindSafe was accepted on bullet and on a grid but left their good/bad paints red and green.
it('swaps the good/bad paints of a bullet delta and of the panels of a grid under colorblindSafe', () => {
  const plain = (paint: unknown): number => Array.isArray(paint) ? paint.reduce((sum: number, item) => sum + plain(item), 0)
    : paint === null || typeof paint !== 'object' ? 0
    : Object.values(paint).reduce((sum: number, item) => sum + plain(item), 0)
      + (['good', 'bad', 'goodFill', 'badFill'].includes((paint as { token?: string }).token ?? '') && !('theme' in paint) ? 1 : 0);
  const unswapped = (geometry: Geometry) => plain([geometry.scene, geometry.labels]);
  const drawn = (spec: object) => {
    const result = layoutResolvedRequest(resolveChartRequest({ ...spec, options: { colorblindSafe: true } } as never));
    if (result.refused) throw new Error('chart refused');
    return result as Geometry;
  };
  const bullet = drawn({ type: 'bullet', data: { rows: [
    { id: 'rev', label: 'Revenue', value: { number: 80 }, target: { number: 100 } },
    { id: 'cost', label: 'Cost', value: { number: 120 }, target: { number: 100 }, direction: 'lowerIsBetter' },
  ] } });
  expect(unswapped(bullet)).toBe(0);
  // Its toned bands and their key stayed red and green beside gap figures in the safe pair.
  const zones = drawn({ type: 'bullet', data: { rows: [{ id: 'spend', label: 'Spend', value: 98, target: 100,
    bands: [{ to: 90, label: 'Below', tone: 'bad' }, { to: 110, label: 'On plan', tone: 'good' }] }] } });
  const plainTheme = resolveTheme(undefined);
  const otherPair = { ...plainTheme, color: { ...plainTheme.color, good: '#ff00ff', goodFill: '#ff00ff', bad: '#00ff00', badFill: '#00ff00' } };
  const fills = (theme: typeof plainTheme) => zones.scene.flatMap(node => node.t === 'rect' && node.fill ? [resolvePaint(node.fill, theme)] : []);
  expect(fills(otherPair)).toEqual(fills(plainTheme));
  // Bar and variance swapped only their sign colours, so a series coloured good or bad stayed green or red.
  const roles = { categories: ['A', 'B'], series: [{ id: 'on', label: 'On time', colorRole: 'good', values: [62, 48] }, { id: 'late', label: 'Late', colorRole: 'bad', values: [18, 30] }] };
  expect(unswapped(drawn({ type: 'bar', data: roles }))).toBe(0);
  const column = getFixtures('column').find(fixture => JSON.stringify(drawnPlain(fixture)).includes('"token":"good'));
  if (!column) throw new Error('no column fixture paints a good/bad pair');
  const grid = drawn({ type: 'grid', data: { panels: [{ id: 'p', type: 'column', data: column.data, options: column.options }] } });
  expect(unswapped(grid)).toBe(0);
  const panels = (grid.marks as { panels: { chart?: { geometry: Geometry } }[] }).panels;
  expect(panels.reduce((sum, panel) => sum + (panel.chart ? unswapped(panel.chart.geometry) : 0), 0)).toBe(0);

  function drawnPlain(fixture: { data: unknown; options?: object }) {
    const result = layoutResolvedRequest(resolveChartRequest({ type: 'column', data: fixture.data, options: { ...fixture.options } } as never));
    return result.refused ? [] : [result.scene, result.labels];
  }
});

describe('waterfall columnOverrides', () => {
  const data = { items: [
    { id: 'open', label: 'Opening balance of the fiscal year', type: 'total', value: 100 },
    { id: 'gain', label: 'Renewals and upgrades of contracts', value: 20 },
    { id: 'close', label: 'Closing balance of the fiscal year', type: 'total' },
  ] };
  type Bars = { marks: { bars: { rect: { x: number; y: number; w: number; h: number } }[] }; warnings: { code: string }[]; scene: unknown[] };
  const draw = (options: object) => requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'waterfall', data, options: { title: 'Bridge', ...options } }))) as unknown as Bars;
  it('refuses the key on an authored vertical bridge', () => {
    const body = render({ spec: { type: 'waterfall', data, options: { title: 'Bridge', variant: 'vertical', columnOverrides: { label: { width: 100 } } } }, format: 'svg' } as never).body as any;
    expect(body.ok).toBe(false);
  });
  // An omitted variant must pick the same form with and without the key, and a vertical result must say the key did nothing.
  it('never changes the automatic form', () => {
    for (const width of [320, 480, 960]) {
      const plain = draw({ size: { width } });
      const keyed = draw({ size: { width }, columnOverrides: { label: { width: 90 } } });
      const rows = (geometry: Bars) => geometry.marks.bars.every((bar) => bar.rect.x >= geometry.marks.bars[0]!.rect.x);
      expect(rows(keyed)).toEqual(rows(plain));
      if (keyed.warnings.some((warning) => warning.code === 'option-ignored')) expect(keyed.marks.bars.map((bar) => bar.rect)).toEqual(plain.marks.bars.map((bar) => bar.rect));
    }
  });
  it('sets the name band of a horizontal bridge', () => {
    const narrow = draw({ variant: 'horizontal', size: { width: 720 }, columnOverrides: { label: { width: 260 } } });
    const plain = draw({ variant: 'horizontal', size: { width: 720 } });
    expect(narrow.marks.bars[0]!.rect.x).not.toBe(plain.marks.bars[0]!.rect.x);
    expect(draw({ variant: 'horizontal', size: { width: 720 }, columnOverrides: { nope: { width: 90 } } }).warnings.map((warning) => warning.code)).toContain('generated-id-unknown');
  });
});

// Chart-wide placement must preserve legacy output and the meaning of an authored falling-step pin.
it('keeps auto bridge output and existing pins unchanged in either orientation', () => {
  const definition = getChartDefinition('waterfall')!;
  const data = definition.normalize({ items: [
    { id: 'open', type: 'total', value: 100 }, { id: 'loss', value: -50 }, { id: 'close', type: 'total' },
  ] });
  for (const variant of ['vertical', 'horizontal']) {
    const options = { ...definition.defaults, variant, size: { width: 720, height: 400 } };
    const draw = (extra: object) => requireGeometry(definition.layout(data, { ...options, ...extra } as never));
    expect(draw({ labelPosition: 'auto' })).toEqual(draw({}));
    const pin = { labelPlacements: { 'sum:loss': variant === 'vertical' ? 'insideEnd' : 'outsideLeft' } };
    const original = draw(pin).labels.find(label => label.id === 'sum:loss');
    const positioned = draw({ ...pin, labelPosition: 'center' }).labels.find(label => label.id === 'sum:loss');
    expect(positioned?.hidden).toBeUndefined();
    expect(positioned?.rect).toEqual(original?.rect);
    expect(positioned?.slot).toBe(original?.slot);
    expect(draw({ labelPosition: 'center' }).plot).toEqual(draw({}).plot);
  }
});

// Every row name keeps its seat: a negative total's outside seat lay on its name and refused a chart that auto draws.
it('draws a horizontal bridge with a negative total at outsideEnd', () => {
  const definition = getChartDefinition('waterfall')!;
  const data = definition.normalize({ items: [
    { id: 'open', type: 'total', value: 100 }, { id: 'step', value: -150 }, { id: 'close', type: 'total' },
  ] });
  const result = requireGeometry(definition.layout(data, { ...definition.defaults, variant: 'horizontal', labelPosition: 'outsideEnd', size: { width: 720, height: 400 } } as never));
  expect(result.labels.find(label => label.id === 'total:close')?.hidden).toBeUndefined();
  expect(result.labels.find(label => label.id === 'total:close')?.slot).toBe('outsideRight');
});

// A trend arm placed before the values took the only seat of a segmented step, and the row rule then hid every step value.
it('keeps every value of a bridge with a trend arm at each position', () => {
  const definition = getChartDefinition('waterfall')!;
  const data = definition.normalize({ items: [
    { id: 'fy21', label: 'FY21', type: 'total', value: 142 }, { id: 'price', label: 'Price', value: 38 },
    { id: 'volume', label: 'Volume', segments: [{ id: 'b2b', label: 'B2B', value: 11 }, { id: 'b2c', label: 'B2C', value: 6 }] },
    { id: 'gross', label: 'Gross', type: 'subtotal' }, { id: 'cost', label: 'Cost', value: -24 }, { id: 'fy24', label: 'FY24', type: 'total' },
  ] });
  for (const labelPosition of ['center', 'insideEnd', 'insideBase', 'outsideEnd']) {
    const result = requireGeometry(definition.layout(data, { ...definition.defaults, variant: 'vertical', labelDensity: 'full', labelPosition, annotations: [{ kind: 'cagr' }] } as never));
    expect(result.labels.filter(label => /^(sum|total):/.test(label.id) && label.hidden).map(label => label.id)).toEqual([]);
  }
});

// A count on a new seat read as displaced, so a histogram kept only its tallest bin's count.
it('keeps the counts of a histogram at each position', () => {
  const definition = getChartDefinition('histogram')!;
  const fixture = getFixtures('histogram').find(entry => entry.id === 'claim-amount-open-tail')!;
  const auto = requireGeometry(definition.layout(definition.normalize(fixture.data), { ...definition.defaults, ...fixture.options } as never));
  const shown = (labels: typeof auto.labels) => labels.filter(label => label.kind === 'point' && !label.hidden).length;
  const positioned = requireGeometry(definition.layout(definition.normalize(fixture.data), { ...definition.defaults, ...fixture.options, labelPosition: 'outsideEnd' } as never));
  expect(shown(positioned.labels)).toBe(shown(auto.labels));
});

// A bridge crosses zero by geometry, so the sign of the step must not choose its inside end.
it('uses the farther-from-zero bridge edge and the upper edge on a tie', () => {
  const definition = getChartDefinition('waterfall')!;
  for (const [start, delta, upper] of [[100, -50, true], [-100, 50, false], [-50, 100, true]] as const) {
    const data = definition.normalize({ items: [
      { id: 'open', type: 'total', value: start }, { id: 'step', value: delta }, { id: 'close', type: 'total' },
    ] });
    const result = requireGeometry(definition.layout(data, { ...definition.defaults, variant: 'vertical', labelPosition: 'insideEnd', size: { width: 720, height: 400 } } as never));
    const label = result.labels.find(label => label.id === 'sum:step')!;
    const rect = (result.marks as { bars: { id: string; rect: Geometry['plot'] }[] }).bars.find(bar => bar.id === 'step')!.rect;
    expect(label.hidden).toBeUndefined();
    expect(label.slot).toBe('insideBarEnd');
    expect(label.rect.y).toBeCloseTo(upper ? rect.y + 2 : rect.y + rect.h - label.rect.h - 2);
  }
});

// A grey step could not carry its value inside: a plain step took no colorRole, and labelPosition did not reach the value of a one-segment step.
it('paints a plain step in its colorRole and places the value of a one-segment step by labelPosition', () => {
  const run = (step: object) => {
    const drawn = layoutResolvedRequest(resolveChartRequest({ type: 'waterfall', data: { items: [
      { id: 'open', type: 'total', value: 100 }, { id: 'cut', ...step }, { id: 'close', type: 'total' },
    ] }, options: { labelPosition: 'center', size: { width: 640, height: 360 } } } as never));
    if (drawn.refused) throw new Error('waterfall refused');
    const bar = drawn.scene.find((node) => node.t === 'rect' && node.part === 'segment' && node.owner?.categoryId === 'cut');
    const value = drawn.labels.find((label) => label.id === 'sum:cut');
    return [bar?.t === 'rect' && bar.fill, value?.slot, value?.hidden];
  };
  expect(run({ value: -20, colorRole: 'neutralLight' })).toEqual([{ token: 'neutralLight' }, 'insideBarCenter', undefined]);
  expect(run({ segments: [{ id: 'x', value: -20, colorRole: 'neutralLight' }] })).toEqual([{ token: 'neutralLight' }, 'insideBarCenter', undefined]);
});

// A fill on a total or subtotal value was accepted and dropped: the bar kept color.total and no warning said so.
it('paints a total and a subtotal in their authored value fill, as it paints a step', () => {
  const drawn = layoutResolvedRequest(resolveChartRequest({ type: 'waterfall', data: { items: [
    { id: 'open', type: 'total', value: { number: 100, fill: '#AA3300' } }, { id: 'gain', value: { number: 12, fill: '#AA3300' } },
    { id: 'sub', type: 'subtotal', value: { number: 112, fill: '#AA3300' } }, { id: 'close', type: 'total' },
  ] } } as never));
  if (drawn.refused) throw new Error('waterfall refused');
  const fillOf = (id: string) => drawn.scene.find(node => node.t === 'rect' && node.part === 'segment' && node.owner?.categoryId === id);
  for (const id of ['open', 'gain', 'sub']) expect(fillOf(id)).toMatchObject({ fill: { css: '#AA3300' } });
  expect(fillOf('close')).toMatchObject({ fill: { token: 'total' } });
});

// A balance that fell to zero sent every step value to the note: the last step's seats met the baseline and the category names.
it('labels every step of a bridge whose last step ends on the baseline', () => {
  for (const last of [-50, -4]) {
    const geometry = layoutResolvedRequest(resolveChartRequest({
      type: 'waterfall',
      data: { items: [{ id: 'open', label: 'Open', type: 'total', value: 100 }, { id: 'x', label: 'Fees', value: -30 }, { id: 'y', label: 'Tax', value: -70 - last }, { id: 'z', label: 'Rent', value: last }] },
      options: { size: { width: 720, height: 360 } },
    } as never)) as Geometry;
    expect(geometry.labels.filter((l) => l.id.startsWith('sum:') && l.hidden).map((l) => l.id)).toEqual([]);
  }
});

// A segment's authored fill painted only its own bar: the key swatch and the total's derived part took theme colours, so they disagreed.
it('paints a segment id in its first authored fill on every bar, in the key and on a derived total, and warns once when fills differ', () => {
  const step = (id: string, north: string) => ({ id, segments: [{ id: 'n', label: 'North', value: { number: 6, fill: north } }, { id: 's', label: 'South', value: 4 }] });
  const drawn = layoutResolvedRequest(resolveChartRequest({ type: 'waterfall', data: { items: [
    step('q1', '#1F6F8B'), step('q2', '#AA3300'), step('q3', '#33AA00'), { id: 'year', type: 'total' },
  ] }, options: { size: { width: 640, height: 360 } } } as never));
  if (drawn.refused) throw new Error('waterfall refused');
  const north = drawn.scene.flatMap((node) => node.t === 'rect' && (node.owner?.segmentId === 'n' || node.owner?.seriesId === 'n') ? [[node.owner.categoryId ?? node.part, node.fill]] : []);
  expect(north).toEqual(['swatch', 'q1', 'q2', 'q3', 'year'].map((owner) => [owner, { css: '#1F6F8B' }]));
  expect(drawn.warnings.filter((warning) => warning.code === 'segment-identity-mismatch')).toHaveLength(1);
});

// The data table headed a part with its last name, while the chart and its key print the first one.
it('names a segment id in the data table as the chart does when its names differ', () => {
  const request = resolveChartRequest({ type: 'waterfall', data: { items: [
    { id: 'up', segments: [{ id: 'w', label: 'Europe', value: 20 }, { id: 'e', label: 'Asia', value: 10 }] },
    { id: 'down', segments: [{ id: 'w', label: 'EMEA', value: -5 }, { id: 'e', label: 'Asia', value: -4 }] }, { id: 'end', type: 'total' },
  ] } } as never);
  const records = interactionRecords({ request, geometry: layoutResolvedRequest(request), scope: request.scope, claims: [] } as never);
  expect(accessibleDataTable(records).columns.map((column) => column.label)).toEqual(['Europe', 'Asia']);
});

type BridgeItem = { id: string; label?: string; type?: string; value?: number; segments?: { id: string; label?: string; value: number }[] };
/** The labels a bridge prints, by id. */
const printed = (items: BridgeItem[], options: object) => {
  const chart = layoutResolvedRequest(resolveChartRequest({ type: 'waterfall', data: { items }, options } as never));
  if (chart.refused) throw new Error('bridge refused');
  return new Map(chart.labels.filter((label) => label.hidden === undefined).map((label) => [label.id, label]));
};
const parts = (values: number[]) => values.map((value, i) => ({ id: `p${i}`, label: ['Product', 'Services', 'Licences', 'Projects'][i]!, value }));
const byPart = (open: number[], steps: number[][], close: number[]): BridgeItem[] => [{ id: 's', label: 'Opening', type: 'total', segments: parts(open) },
  ...steps.map((step, i) => ({ id: `d${i}`, label: `Step ${i}`, segments: parts(step) })), { id: 't', label: 'Closing', type: 'total', segments: parts(close) }];

// The two columns of a total of revenue less cost were narrower than their values, and the values went with them.
it('prints the parts of a total with a negative part, upright and in rows', () => {
  const items = byPart([5200, -2600], [[137, -34], [416, -208], [241]], [5994, -2842]);
  for (const options of [{ size: { width: 340 } }, { size: { width: 480 } }, { variant: 'horizontal', size: { width: 720 } }]) {
    const labels = printed(items, options);
    expect(['s', 't'].flatMap((id) => ['p0', 'p1'].map((part) => labels.get(`segment:${id}:${part}`)?.text))).toEqual(['5,200', '−2,600', '5,994', '−2,842']);
  }
});

// After an opening loss the steps stand at the zero line, which took the seat of their values.
it('prints the step values after an opening loss', () => {
  const labels = printed(byPart([157, -168], [[18, 12], [12, 4], [9, 7], [-6, -12]], [190, -157]), { title: 'Result', target: 'slide', size: { width: 420 } });
  expect([0, 1, 2, 3].map((i) => labels.get(`sum:d${i}`)?.text)).toEqual(['+30', '+16', '+16', '−18']);
});

// A total of Revenue 140 and Cost -95 stood 140 high under the number 45, with both values on the paint of the last part.
it('draws a total with a negative part down to the level its connector meets', () => {
  for (const variant of ['vertical', 'horizontal']) {
    const { data, options } = resolveChartRequest({
      type: 'waterfall', options: { variant },
      data: { items: [
        { id: 'retail', segments: [{ id: 'revenue', value: 80 }, { id: 'cost', value: -50 }] },
        { id: 'online', segments: [{ id: 'cost', value: -45 }, { id: 'revenue', value: 60 }] },
        { id: 'group', type: 'total' },
      ] },
    } as never);
    const chart = requireGeometry(getChartDefinition('waterfall')!.layout(data as never, options as never)) as Geometry<{
      bars: { id: string; segments: { id: string; rect: { x: number; y: number; w: number; h: number } }[] }[];
    }>;
    const [revenue, cost] = ['revenue', 'cost'].map((id) => chart.marks.bars.find((bar) => bar.id === 'group')!.segments.find((segment) => segment.id === id)!.rect);
    const connector = chart.scene.find((node) => node.id === 'connector:online:group');
    if (connector?.t !== 'line') throw new Error('connector missing');
    if (variant === 'vertical') {
      expect(cost!.x).toBeGreaterThan(revenue!.x + revenue!.w);
      expect(cost!.y + cost!.h).toBeCloseTo(connector.y1);
    } else {
      expect(cost!.y).toBeGreaterThan(revenue!.y + revenue!.h);
      expect(cost!.x).toBeCloseTo(connector.x1);
    }
    expect(chart.labels.find((label) => label.id === 'total:group')?.text).toBe('45');
  }
});

// A value under its row read as the next step's, and the values of short parts were lost.
it('prints a value of a broken horizontal bridge inside its own part', () => {
  const items = byPart([250, 135, 40], [[11, 14, 5], [15, 12, 17], [-4, -17, -16], [15, 17, 11]], [287, 161, 57]);
  const labels = [...printed(items, { variant: 'horizontal', valueAxis: { break: 'auto' }, size: { width: 720 } }).values()].filter((label) => label.id.startsWith('segment:'));
  expect(labels.length).toBeGreaterThanOrEqual(14);
  expect(labels.filter((label) => !label.slot?.startsWith('inside'))).toEqual([]);
});

// The parts of the steps took the seats of the step values: a narrow stacked bridge with a break printed no step value.
it('prints every step value of a narrow stacked bridge with a break', () => {
  const steps = [[197, 1179, 515, 604], [72, 228, 622, 515], [679, -431, 325, 348], [-1, 67, 652, 480], [628, 1058, 757, 1200], [251, 531, 1269, 514]];
  const labels = printed(byPart([4081, 8955, 5699, 8679], steps, [5907, 11587, 9839, 12340]), { title: 'Bridge by line', target: 'slide', valueAxis: { break: 'auto' }, size: { width: 420 } });
  expect(steps.filter((_, i) => !labels.has(`sum:d${i}`))).toEqual([]);
});

// A break from 66 to 1,200 over a total of 820, 410 and 95 drew 95 taller than 820, with no cut on any bar.
it('keeps the order of the segments of a stacked total under a requested break', () => {
  const segments = (...values: number[]) => values.map((value, i) => ({ id: `s${i}`, value }));
  const items = [{ id: 'open', type: 'total', segments: segments(820, 410, 95) }, { id: 'volume', segments: segments(64, 38, 4) },
    { id: 'churn', segments: segments(-41, -12, -9) }, { id: 'close', type: 'total', segments: segments(843, 436, 90) }];
  const draw = (options: object) => {
    const chart = layoutResolvedRequest(resolveChartRequest({ type: 'waterfall', data: { items }, options } as never));
    if (chart.refused) throw new Error('bridge refused');
    const heights = (chart.marks as { bars: { id: string; segments: { rect: { w: number; h: number } }[] }[] }).bars.find((bar) => bar.id === 'open')!
      .segments.map(({ rect }) => 'variant' in options ? rect.w : rect.h);
    return { heights, cuts: chart.scene.filter((node) => node.part === 'barBreak').length, codes: chart.warnings.map((warning) => warning.code) };
  };
  for (const options of [{ valueAxis: { break: 'auto' } }, { valueAxis: { break: { from: 100, to: 1200 } } }]) {
    const { heights: [large, middle, small] } = draw(options);
    expect(large!).toBeGreaterThan(middle!);
    expect(middle!).toBeGreaterThan(small!);
  }
  expect(draw({ valueAxis: { break: { from: 100, to: 1200 } } }).codes).toContain('axis-break-height-order');
  // The engine does not advise a break that these totals cannot take, and a break inside one segment still cuts each total.
  expect(draw({}).codes).not.toContain('waterfall-base-dominates');
  expect(draw({ valueAxis: { break: { from: 300, to: 600 } } }).cuts).toBe(2);
  // Rows have no seat for the values of parts that are short on a whole axis: a horizontal bridge takes the break and cuts both totals.
  const rows = draw({ variant: 'horizontal', valueAxis: { break: 'auto' } });
  expect(rows.cuts).toBe(2);
  // The value of the cut part stands beside the cut.
  const labels = printed(byPart([1818, 768, 277], [[12, 113, 130], [84, 109, 37], [-138, -77, -108], [102, 51, 101]], [1878, 964, 437]), { variant: 'horizontal', title: 'Bridge by line', valueAxis: { break: 'auto' }, size: { width: 420 } });
  expect(['s', 't'].map((id) => labels.get(`segment:${id}:p0`)?.text)).toEqual(['1,818', '1,878']);
});

// A German bridge printed "net −8" on a step whose segments change sign.
it('takes the word before a net step value from the string table', () => {
  const data = { items: [{ id: 'open', type: 'total', value: 60 }, { id: 'step', segments: [{ id: 'plus', value: 25 }, { id: 'minus', value: -33 }] }, { id: 'close', type: 'total' }] };
  const stepValue = (options: object) => {
    const chart = layoutResolvedRequest(resolveChartRequest({ type: 'waterfall', data, options } as never));
    return chart.refused ? undefined : chart.labels.find((label) => label.id === 'sum:step')?.text;
  };
  expect(stepValue({})).toBe('net −8');
  expect(stepValue({ locale: 'de' })).toBe('netto −8');
  expect(stepValue({ strings: { net: 'Saldo' } })).toBe('Saldo −8');
});

// The parts −15 and +40 of a step were left off the picture and no warning named them.
it('names the segment values that are too short to print', () => {
  const { segments, options } = { segments: [{ id: 'eu', label: 'Europe', value: -15 }, { id: 'us', label: 'US', value: 40 }], options: { size: { width: 720, height: 404 } } };
  const draw = (items: object[]) => layoutResolvedRequest(resolveChartRequest({ type: 'waterfall', data: { items }, options } as never)).warnings
    .filter((warning) => warning.code === 'sliver-labels-hidden').map((warning) => warning.message);
  const messages = draw([{ id: 'open', type: 'total', value: 900 }, { id: 'step', label: 'Price', segments }, { id: 'close', type: 'total' }]);
  expect(messages).toHaveLength(1);
  expect(messages[0]).toContain('Europe in Price');
});

// A break made to read the steps left no room over the highest one on a short card, and all six step values went with it.
it('prints every step value over a broken axis on a short card', () => {
  const chart = layoutResolvedRequest(resolveChartRequest({ type: 'waterfall', data: { items: [
    { id: 's', label: 'Opening', type: 'total', value: 12000 }, { id: 'a', label: 'Pricing', value: 180 }, { id: 'b', label: 'Volume', value: 240 },
    { id: 'c', label: 'Mix', value: -90 }, { id: 'd', label: 'Churn', value: -150 }, { id: 'e', label: 'New', value: 260 }, { id: 'f', label: 'Other', value: 110 },
    { id: 't', label: 'Closing', type: 'total' },
  ] }, options: { title: 'Run-rate bridge', valueAxis: { break: { from: 2000, to: 11000 } }, size: { width: 720, height: 240 } } } as never));
  expect(chart.refused ? [] : chart.labels.filter((label) => label.id.startsWith('sum:') && label.hidden === undefined)).toHaveLength(6);
});

// A narrow growth bridge printed every second step value, so its largest steps had no number.
it('prints every step value of a narrow bridge, further out where neighbours meet', () => {
  const steps = [150, 167, 87, 48, 38, 69, 116, 93];
  const chart = layoutResolvedRequest(resolveChartRequest({ type: 'waterfall', data: { items: [
    { id: 's', label: 'Opening', type: 'total', value: 1200 }, ...steps.map((value, i) => ({ id: `d${i}`, label: `Step ${i}`, value })), { id: 't', label: 'Closing', type: 'total' },
  ] }, options: { title: 'Run-rate bridge', unit: '$k', size: { width: 375, height: 240 } } } as never));
  const values = chart.refused ? [] : chart.labels.filter((label) => label.id.startsWith('sum:') && label.hidden === undefined);
  expect(values.map((label) => label.text)).toEqual(steps.map((value) => `+${value}`));
});

// The bracket with the total change, which the author asked for, gave way to the step values of a narrow bridge.
it('keeps a requested total change on a narrow bridge', () => {
  const names = ['Volume', 'Price', 'Mix', 'Churn', 'New customers', 'Currency', 'Raw material cost inflation', 'One-off legal settlement'];
  const labels = printed([{ id: 's', label: 'FY24', type: 'total', value: 1200 }, ...[-101, -188, 1128, -876, 789, 39, 210, -460].map((value, i) => ({ id: `d${i}`, label: names[i]!, value })),
    { id: 't', label: 'FY25', type: 'total' }], { title: 'Run-rate bridge', unit: '$m', valueAxis: { break: 'auto' }, target: 'slide', annotations: [{ kind: 'diff', from: 's', to: 't' }], size: { width: 480 } });
  expect([...labels.keys()].filter((id) => id.startsWith('annotation:'))).toHaveLength(1);
});
