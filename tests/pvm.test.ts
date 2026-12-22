/**
 * PVM: the decomposition is the product. A wrong split is invisible to a
 * reader because every bar still adds up, so these tests assert the ARITHMETIC
 * first and the picture second.
 */

import { describe, expect, it } from 'vitest';
import { render } from '../src/cli/render';
import { resolveChartRequest, layoutResolvedRequest } from '../src/core/request';
import { requireGeometry } from '../src/core/sizing';
import '../src/core/charts';
import { claimsForChart } from '../src/core/claims';
import { assertReconciles, decomposePvm } from '../src/core/charts/pvm/decompose';
import { fixtures } from '../src/core/charts/pvm/fixtures';
import { assertClosingLevel, layoutPvm as layoutPvmRaw } from '../src/core/charts/pvm/layout';
import { withEngineNotes } from '../src/core/notes';
import type { PvmData, PvmDerived, PvmOptions } from '../src/core/charts/pvm/types';
import { NormalizeError } from '../src/core/normalize/shared';

import { getChartDefinition } from '../src/core/registry';
import type { Geometry, SceneNode } from '../src/core/types/scene';

// Raw layout unit calls use the same note lifetime as the registered chart.
const layoutPvm: typeof layoutPvmRaw = (...args) => withEngineNotes(() => layoutPvmRaw(...args));

function options(index: number): PvmOptions {
  const definition = getChartDefinition('pvm')!;
  return { ...definition.defaults, ...(fixtures[index]!.options ?? {}) } as PvmOptions;
}

function laid(index: number, extra: Partial<PvmOptions> = {}) {
  return layoutPvm(fixtures[index]!.data, { ...options(index), ...extra });
}

/** Independent re-derivation of the contract, from the definitions only. */
function reference(data: PvmData) {
  const common = data.items.filter((i) => i.prior.qty > 0 && i.current.qty > 0);
  const fresh = data.items.filter((i) => i.prior.qty === 0 && i.current.qty > 0);
  const lost = data.items.filter((i) => i.prior.qty > 0 && i.current.qty === 0);
  const Q0 = common.reduce((a, i) => a + i.prior.qty, 0);
  const Q1 = common.reduce((a, i) => a + i.current.qty, 0);
  const pbar0 = common.reduce((a, i) => a + i.prior.revenue, 0) / Q0;
  const p0 = (i: PvmData['items'][number]) => i.prior.revenue / i.prior.qty;
  const p1 = (i: PvmData['items'][number]) => i.current.revenue / i.current.qty;
  return {
    price: common.reduce((a, i) => a + (p1(i) - p0(i)) * i.current.qty, 0),
    priceLaspeyres: common.reduce((a, i) => a + (p1(i) - p0(i)) * i.prior.qty, 0),
    joint: common.reduce((a, i) => a + (p1(i) - p0(i)) * (i.current.qty - i.prior.qty), 0),
    volume: (Q1 - Q0) * pbar0,
    mix: common.reduce((a, i) => a + (i.current.qty - (Q1 * i.prior.qty) / Q0) * (p0(i) - pbar0), 0),
    new: fresh.reduce((a, i) => a + i.current.revenue, 0),
    lost: -lost.reduce((a, i) => a + i.prior.revenue, 0),
    delta:
      data.items.reduce((a, i) => a + i.current.revenue, 0) -
      data.items.reduce((a, i) => a + i.prior.revenue, 0),
  };
}

const allCommon: PvmData = {
  items: [
    { id: 'a', prior: { qty: 100, revenue: 1000 }, current: { qty: 120, revenue: 1380 } },
    { id: 'b', prior: { qty: 400, revenue: 2000 }, current: { qty: 300, revenue: 1650 } },
    { id: 'c', prior: { qty: 50, revenue: 1500 }, current: { qty: 90, revenue: 2520 } },
  ],
};

const withNewAndLost: PvmData = {
  items: [
    ...allCommon.items,
    { id: 'fresh', prior: { qty: 0, revenue: 0 }, current: { qty: 40, revenue: 900 } },
    { id: 'gone', prior: { qty: 25, revenue: 750 }, current: { qty: 0, revenue: 0 } },
  ],
};

// One item whose price REVERSES the portfolio direction: everything else gets
// dearer, this one gets much cheaper.
const priceReversal: PvmData = {
  items: [
    { id: 'a', prior: { qty: 100, revenue: 1000 }, current: { qty: 110, revenue: 1210 } },
    { id: 'b', prior: { qty: 200, revenue: 4000 }, current: { qty: 260, revenue: 5720 } },
    { id: 'c', prior: { qty: 80, revenue: 3200 }, current: { qty: 300, revenue: 3000 } },
  ],
};

const shapes: [string, PvmData][] = [
  ['all-common', allCommon],
  ['with new and lost', withNewAndLost],
  ['price reversal', priceReversal],
];

describe('pvm decomposition', () => {
  it.each(shapes)('%s: the five effects reconcile to the total change exactly', (_name, data) => {
    const { derived } = decomposePvm(data, 'in-price');
    const expected = reference(data);
    expect(derived.effectValues.volume).toBeCloseTo(expected.volume, 9);
    expect(derived.effectValues.mix).toBeCloseTo(expected.mix, 9);
    expect(derived.effectValues.price).toBeCloseTo(expected.price, 9);
    expect(derived.effectValues.new ?? 0).toBeCloseTo(expected.new, 9);
    expect(derived.effectValues.lost ?? 0).toBeCloseTo(expected.lost, 9);
    expect(derived.delta).toBe(expected.delta);
    // Zero to within one ulp. Bit-exact zero is not achievable in double
    // precision for a decomposition built from divisions, and claiming it
    // would be the kind of number this package exists to refuse.
    expect(Math.abs(derived.relativeResidual)).toBeLessThanOrEqual(Number.EPSILON);
  });

  it.each(shapes)('%s: the interaction split reproduces the single price bar', (_name, data) => {
    const single = decomposePvm(data, 'in-price').derived;
    const split = decomposePvm(data, 'separate').derived;
    expect(split.effectValues['price-laspeyres']! + split.effectValues.joint!).toBeCloseTo(
      single.effectValues.price!,
      9,
    );
    expect(split.delta).toBe(single.delta);
    expect(Math.abs(split.relativeResidual)).toBeLessThanOrEqual(Number.EPSILON);
    expect(single.effectValues['price-laspeyres']).toBeUndefined();
    expect(split.effectValues.price).toBeUndefined();
  });

  it('is invariant to the order of items', () => {
    const reversed: PvmData = { items: [...withNewAndLost.items].reverse() };
    const base = decomposePvm(withNewAndLost, 'in-price').derived;
    const flipped = decomposePvm(reversed, 'in-price').derived;
    for (const id of ['volume', 'mix', 'price', 'new', 'lost']) {
      expect(flipped.effectValues[id], id).toBeCloseTo(base.effectValues[id]!, 9);
    }
  });

  it('omits an empty bucket rather than drawing a fake zero bar, and records the omission', () => {
    const geometry = layoutPvm(allCommon, { title: 'a' });
    const derived = geometry.derived as PvmDerived;
    expect(derived.effects.map((e) => e.id)).toEqual(['volume', 'mix', 'price']);
    expect(derived.omittedEffects).toEqual(['new', 'lost']);
    expect(geometry.scene.some((n) => n.owner?.categoryId === 'new')).toBe(false);
  });

  it('draws and labels an effect that is exactly zero — absence must be readable', () => {
    // Every common item shares the prior price, so mix is identically zero.
    const flatPrices: PvmData = {
      items: [
        { id: 'a', prior: { qty: 100, revenue: 1000 }, current: { qty: 150, revenue: 1650 } },
        { id: 'b', prior: { qty: 200, revenue: 2000 }, current: { qty: 300, revenue: 3600 } },
      ],
    };
    const geometry = layoutPvm(flatPrices, { title: 'Mix is exactly zero', unit: '€k' });
    const derived = geometry.derived as PvmDerived;
    expect(derived.effectValues.mix).toBe(0);
    expect(geometry.marks.bars.some((bar) => bar.id === 'mix')).toBe(true);
    const label = geometry.labels.find((candidate) => candidate.id === 'sum:mix');
    expect(label?.hidden ?? false).toBe(false);
    expect(label?.text).toBe('0');
  });

  // The page showed both totals but never their difference, so a reader had to subtract.
  it('prints the net change over the closing column, and netChange false removes it', () => {
    const geometry = laid(0);
    const derived = geometry.derived as PvmDerived;
    const net = geometry.labels.find((label) => label.id === 'net:current');
    // Default number rule: before one fixed decimal ("+15.3%"). The change in percent prints two digits ("+15%").
    const pct = (derived.delta / derived.priorRevenue) * 100;
    const percent = pct.toFixed(Math.max(0, 1 - Math.floor(Math.log10(Math.abs(pct))))).replace('-', '\u2212');
    expect(net?.text).toContain(`(${derived.delta > 0 ? '+' : ''}${percent}%)`);
    expect(laid(0, { netChange: false }).labels.some((label) => label.id === 'net:current')).toBe(false);
  });

  // On a narrow chart the percent stood left of the bar's centre, under the start of the longer change.
  it('centres both lines of a net change over the closing column', () => {
    const net = (width: number) => requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'pvm', data: fixtures[0]!.data, options: { ...options(0), size: { width } } } as never)))
      .labels.find((label) => label.id === 'net:current')!;
    expect([net(480).lines.length, net(480).align]).toEqual([2, 'middle']);
    expect([net(960).lines.length, net(960).align]).toEqual([1, undefined]);
  });

  // Equal revenue with changed quantities left float residue in the accumulated closing level, and the net change printed a loss of 1 on an unchanged revenue.
  it('prints no net change when the revenue is unchanged', () => {
    const items = [{ id: 'a', label: 'Widget', prior: { qty: 3, revenue: 100 }, current: { qty: 7, revenue: 100 } }];
    const geometry = layoutPvm({ items } as PvmData, { ...getChartDefinition('pvm')!.defaults, size: { width: 888, height: 396 } } as PvmOptions);
    expect((geometry.derived as PvmDerived).delta).toBe(0);
    expect(geometry.labels.some((label) => label.id.startsWith('net:'))).toBe(false);
  });

  it('refuses a step highlight while the effects take their sign\'s colour, and keeps it under a palette', () => {
    const refusal = (extra: Partial<PvmOptions>) => laid(0, { highlight: 'price', ...extra }).warnings
      .find((warning) => warning.code === 'pvm-highlight-on-sign');
    expect([refusal({}), refusal({ palette: 'atlantic' })]).toMatchObject([
      { severity: 'error', field: ['options', 'highlight'], fix: [{ op: 'remove', path: '/options/highlight' }] },
      undefined,
    ]);
  });

  it('carries every effect and the reconciliation into the claims receipt', () => {
    const geometry = laid(0);
    const derived = geometry.derived as PvmDerived;
    const claims = claimsForChart('pvm', geometry as never);
    for (const effect of derived.effects) {
      const claim = claims.find((c) => c.id === `pvm:effect:${effect.id}`);
      expect(claim, effect.id).toBeDefined();
      expect(claim!.op).toBe('pvm-effect@1');
      // The receipt carries the effect at 12 significant digits.
      expect(claim!.output.raw).toBeCloseTo(effect.value, 6);
      // The inputs are not the same two endpoints (`priorRevenue`, `currentRevenue`)
      // on every effect: no single effect can be re-derived from two endpoints.
      // The real operands are the per-item terms the decomposition sums,
      // and they add up to the effect — checked here, not just listed.
      expect(claim!.inputs.map((i) => i.ref)).toEqual(
        derived.contributions.map((item) => `${item.id}:${effect.id}`),
      );
      const summed = claim!.inputs.reduce((total, input) => total + (input.value ?? 0), 0);
      expect(summed, effect.id).toBeCloseTo(effect.value, 9);
    }
    const reconciliation = claims.find((c) => c.id === 'pvm:reconciliation')!;
    expect(reconciliation.kind).toBe('reconciliation');
    expect(reconciliation.op).toBe('pvm-reconciliation@1');
    expect(reconciliation.output.raw).toBe(derived.residual);
    // The effects whose residual this IS were the one thing the record left
    // out, so the number it reported could not be checked against the bars it
    // reconciles: delta first, then every effect.
    expect(reconciliation.inputs.map((i) => i.ref)).toEqual([
      'delta',
      ...derived.effects.map((effect) => `effect:${effect.id}`),
    ]);
  });
});

describe('pvm unit invariance — the split is not a fact about the business alone', () => {
  /** The same business, with item `b` counted in cases of 12 instead of units. */
  const inCases = (data: PvmData, id: string, k: number): PvmData => ({
    ...data,
    items: data.items.map((item) =>
      item.id === id
        ? {
            ...item,
            prior: { qty: item.prior.qty / k, revenue: item.prior.revenue },
            current: { qty: item.current.qty / k, revenue: item.current.revenue },
          }
        : item,
    ),
  });

  const rebased = inCases(withNewAndLost, 'b', 12);

  it('Volume and Mix MOVE when one item is recounted in a different unit', () => {
    const units = decomposePvm(withNewAndLost, 'in-price').derived;
    const cases = decomposePvm(rebased, 'in-price').derived;
    // The thing the exhibit has to disclose: two bars a CFO reads as facts.
    expect(cases.effectValues.volume).not.toBeCloseTo(units.effectValues.volume!, 6);
    expect(cases.effectValues.mix).not.toBeCloseTo(units.effectValues.mix!, 6);
    // ...and the three that are invariant, plus the total, which is why the
    // exhibit still reconciles and the reader gets no warning from the picture.
    expect(cases.effectValues.price).toBeCloseTo(units.effectValues.price!, 9);
    expect(cases.effectValues.new).toBeCloseTo(units.effectValues.new!, 9);
    expect(cases.effectValues.lost).toBeCloseTo(units.effectValues.lost!, 9);
    expect(cases.delta).toBe(units.delta);
    // Volume + Mix is invariant: the boundary moves, the pair does not.
    expect(cases.volumeMixCombined).toBeCloseTo(units.volumeMixCombined, 9);
  });

  it("volumeMix: 'combined' is invariant to the counting unit, effect for effect", () => {
    const units = decomposePvm(withNewAndLost, 'in-price', 'combined').derived;
    const cases = decomposePvm(rebased, 'in-price', 'combined').derived;
    expect(units.effects.map((e) => e.id)).toEqual(['volume-mix', 'price', 'new', 'lost']);
    for (const effect of units.effects) {
      expect(cases.effectValues[effect.id], effect.id).toBeCloseTo(effect.value, 9);
    }
    expect(Math.abs(cases.relativeResidual)).toBeLessThanOrEqual(Number.EPSILON);
    // Rescaling EVERY item, not just one, is also inert.
    let all = withNewAndLost;
    for (const id of ['a', 'b', 'c']) all = inCases(all, id, 7);
    const scaled = decomposePvm(all, 'in-price', 'combined').derived;
    for (const effect of units.effects) {
      expect(scaled.effectValues[effect.id], `${effect.id} (all rescaled)`).toBeCloseTo(effect.value, 9);
    }
  });

  it('warns when the counting unit is undeclared, and stops warning once it is', () => {
    const bare = layoutPvm(withNewAndLost, { title: 'a' });
    const warning = bare.warnings.find((w) => w.code === 'pvm-quantity-unit-undeclared');
    expect(warning?.severity).toBe('warn');
    expect(warning?.message).toMatch(/cases rather than units/);
    expect(warning?.suggest).toContain('volumeMix');
    const declared = layoutPvm({ ...withNewAndLost, quantityUnit: 'seats' }, { title: 'a' });
    expect(declared.warnings.map((w) => w.code)).not.toContain('pvm-quantity-unit-undeclared');
    const combined = layoutPvm(withNewAndLost, { title: 'a', volumeMix: 'combined' });
    expect(combined.warnings.map((w) => w.code)).not.toContain('pvm-quantity-unit-undeclared');
  });

  it('rejects a hallucinated volumeMix value by naming the accepted ones', () => {
    let thrown: unknown;
    try {
      layoutPvm(allCommon, { volumeMix: 'merged' as never });
    } catch (error) {
      thrown = error;
    }
    expect((thrown as NormalizeError).code).toBe('pvm-volume-mix-invalid');
    expect((thrown as NormalizeError).suggest).toContain("'split', 'combined'");
    expect(getChartDefinition('pvm')!.optionsSchema.safeParse({ volumeMix: 'merged' }).success).toBe(false);
  });
});

describe('pvm coverage — how much of the book P/V/M actually speak for', () => {
  it('measures the common share in each period', () => {
    const geometry = layoutPvm({ ...withNewAndLost, quantityUnit: 'licences' }, { title: 'a', notes: { show: ['note', 'disclosure'] } });
    const derived = geometry.derived as PvmDerived;
    // common = a,b,c: prior 4,500 of 5,250; current 5,550 of 6,450.
    expect(derived.commonPriorShare).toBeCloseTo(4500 / 5250, 12);
    expect(derived.commonCurrentShare).toBeCloseTo(5550 / 6450, 12);
  });

  it('warns when most of the book churns, so P/V/M cannot be read as the explanation', () => {
    // One small survivor; everything else is new or lost.
    const churn: PvmData = {
      quantityUnit: 'licences',
      items: [
        { id: 'stays', prior: { qty: 100, revenue: 1000 }, current: { qty: 120, revenue: 1320 } },
        { id: 'stays2', prior: { qty: 50, revenue: 400 }, current: { qty: 60, revenue: 510 } },
        { id: 'gone', prior: { qty: 500, revenue: 9000 }, current: { qty: 0, revenue: 0 } },
        { id: 'fresh', prior: { qty: 0, revenue: 0 }, current: { qty: 400, revenue: 8000 } },
      ],
    };
    const geometry = layoutPvm(churn, { title: 'a' });
    const derived = geometry.derived as PvmDerived;
    expect(derived.commonPriorShare).toBeCloseTo(1400 / 10400, 12);
    const warning = geometry.warnings.find((w) => w.code === 'pvm-thin-common-base');
    expect(warning?.severity).toBe('warn');
    expect(warning!.message).toContain('13.5% of prior');
    expect(warning!.message).toContain('18.6% of current');
    // A healthy book does not get the warning.
    expect(
      layoutPvm({ ...withNewAndLost, quantityUnit: 'licences' }, { title: 'a' }).warnings.map((w) => w.code),
    ).not.toContain('pvm-thin-common-base');
  });
});

describe('pvm ordinary corporate magnitudes', () => {
  // A €2.8bn revenue book. Its effects sum to the total change with an ABSOLUTE
  // float gap of ~1.2e-7 — 119x the host waterfall's fixed 1e-9 epsilon, and
  // 1.5e-16 RELATIVE. The previous adapter supplied the closing total as a check
  // value, so this book went to a fixed-ABSOLUTE audit it cannot pass, and the
  // message printed "supplied X != computed X" with X identical on both sides.
  // Measured over 500 seeded EUR-bn books: 300 trip that path, 0 trip the shipped one.
  // A bridge that cannot draw a normal revenue book is not a bridge.
  const bigBook: PvmData = {
    quantityUnit: 'units',
    items: [
      { id: 'i0', prior: { qty: 8506, revenue: 248275044 }, current: { qty: 1109, revenue: 37128468 } },
      { id: 'i1', prior: { qty: 6652, revenue: 467903990 }, current: { qty: 6988, revenue: 509349637 } },
      { id: 'i2', prior: { qty: 5643, revenue: 313085068 }, current: { qty: 5753, revenue: 259066362 } },
      { id: 'i3', prior: { qty: 6181, revenue: 573549626 }, current: { qty: 4173, revenue: 389152726 } },
      { id: 'i4', prior: { qty: 8360, revenue: 677256900 }, current: { qty: 8532, revenue: 686466747 } },
      { id: 'i5', prior: { qty: 6127, revenue: 515386627 }, current: { qty: 8277, revenue: 639158127 } },
    ],
  };

  it('draws a EUR 2.8bn book, whose float error is 119x the host absolute epsilon', () => {
    const derived = decomposePvm(bigBook, 'in-price').derived;
    const gap = Math.abs(derived.delta - derived.effects.reduce((a, e) => a + e.value, 0));
    // The pin: this dataset IS past the absolute epsilon, and is nevertheless right.
    expect(gap).toBeGreaterThan(1e-9);
    expect(Math.abs(derived.relativeResidual)).toBeLessThanOrEqual(Number.EPSILON);
    expect(derived.priorRevenue).toBe(2795457255);

    const geometry = layoutPvm(bigBook, { title: 'a', unit: 'EUR' });
    expect((geometry.derived as PvmDerived).currentRevenue).toBe(2520322067);
    expect(geometry.warnings.map((w) => w.code)).not.toContain('derived-mismatch');
    expect(geometry.marks.bars.length).toBeGreaterThan(2);
  });

  it('still refuses a bridge that genuinely does not land on the current revenue', () => {
    // The host is handed a closing level that
    // is wrong by far more than float noise.
    const derived = decomposePvm(allCommon, 'in-price').derived;
    expect(() =>
      assertClosingLevel({ derived: { totals: { current: derived.currentRevenue + 25 } } } as never, derived),
    ).toThrowError(/does not land on the current-period revenue/);
    expect(() =>
      assertClosingLevel({ derived: { totals: {} } } as never, derived),
    ).toThrowError(/no closing level/);
    // Float-scale disagreement is NOT a refusal.
    expect(() =>
      assertClosingLevel(
        { derived: { totals: { current: derived.currentRevenue * (1 + 1e-15) } } } as never,
        derived,
      ),
    ).not.toThrow();
  });
});

describe('pvm what the reader sees', () => {
  it('the example fixtures draw every effect as a bar, not a hairline', () => {
    for (const [index, fixture] of fixtures.entries()) {
      if (fixture.kind !== 'example') continue;
      const geometry = laid(index);
      const effects = geometry.marks.bars.filter((bar) => bar.id !== 'prior' && bar.id !== 'current');
      const smallest = Math.min(...effects.map((bar) => bar.rect.h));
      // Measured: 10.86px on fy-revenue-bridge, 6.14px on the interaction split.
      // The earlier data drew both at 0.54px, which is a rule, not a bar.
      expect(smallest, `${fixture.id}: smallest effect bar`).toBeGreaterThanOrEqual(5);
    }
  });

  it('no fixture hides a value label, and the torture fixture ships untuned', () => {
    for (const [index, fixture] of fixtures.entries()) {
      const geometry = laid(index);
      expect(geometry.labels.filter((l) => l.hidden).map((l) => l.id), fixture.id).toEqual([]);
      expect(geometry.warnings.map((w) => w.code), fixture.id).not.toContain('label-hidden');
      expect(fixture.options?.labelPlacements, `${fixture.id}: no label pin`).toBeUndefined();
    }
  });

  it('every message title cites only magnitudes the exhibit actually draws', () => {
    for (const [index, fixture] of fixtures.entries()) {
      const derived = laid(index).derived as PvmDerived;
      const drawn = new Set<string>();
      const millions = (v: number) => `$${Math.abs(v / 1000).toFixed(1)}m`;
      for (const effect of derived.effects) drawn.add(millions(effect.value));
      drawn.add(millions(derived.delta));
      // Sums of drawn bars are also checkable by the reader.
      for (const a of derived.effects)
        for (const b of derived.effects) if (a.id !== b.id) drawn.add(millions(a.value + b.value));
      const cited = (fixture.options!.title as string).match(/\$[\d.]+m/g) ?? [];
      expect(cited.length, `${fixture.id}: the title quotes a number`).toBeGreaterThan(0);
      for (const amount of cited) {
        expect(drawn, `${fixture.id}: "${amount}" is a magnitude on the exhibit`).toContain(amount);
      }
      // ...and it names no item, because no item is drawn.
      for (const item of (fixtures[index]!.data as PvmData).items) {
        if (!item.label) continue;
        expect(fixture.options!.title as string, `${fixture.id} names '${item.label}'`).not.toContain(
          item.label,
        );
      }
    }
  });
});

describe('pvm fail-closed behaviour', () => {
  const cases: [string, string, string, () => unknown][] = [
    [
      'pvm-negative-quantity',
      'items[a].current.qty',
      'negative volume',
      () =>
        layoutPvm({
          items: [
            { id: 'a', prior: { qty: 10, revenue: 100 }, current: { qty: -5, revenue: 50 } },
            { id: 'b', prior: { qty: 10, revenue: 100 }, current: { qty: 12, revenue: 130 } },
          ],
        }),
    ],
    [
      'pvm-price-undefined',
      'items[a].current',
      'price cannot be derived',
      () =>
        layoutPvm({
          items: [
            { id: 'a', prior: { qty: 10, revenue: 100 }, current: { qty: 0, revenue: 50 } },
            { id: 'b', prior: { qty: 10, revenue: 100 }, current: { qty: 12, revenue: 130 } },
          ],
        }),
    ],
    [
      'pvm-no-common-base',
      'items',
      'undefined',
      () =>
        layoutPvm({
          items: [
            { id: 'a', prior: { qty: 10, revenue: 100 }, current: { qty: 0, revenue: 0 } },
            { id: 'b', prior: { qty: 0, revenue: 0 }, current: { qty: 12, revenue: 130 } },
          ],
        }),
    ],
    ['empty-data', 'items', 'at least one item', () => layoutPvm({ items: [] })],
    [
      'pvm-non-finite',
      'items[a].current',
      'non-finite',
      () =>
        layoutPvm({
          items: [
            { id: 'a', prior: { qty: 10, revenue: 100 }, current: { qty: 10, revenue: Number.NaN } },
          ],
        }),
    ],
  ];

  it.each(cases)('throws %s rather than drawing an impossible exhibit', (code, path, fragment, run) => {
    let thrown: unknown;
    try {
      run();
    } catch (error) {
      thrown = error;
    }
    expect(thrown, code).toBeInstanceOf(NormalizeError);
    const error = thrown as NormalizeError;
    expect(error.code).toBe(code);
    expect(error.path).toBe(path);
    expect(error.message).toContain(fragment);
    expect(error.suggest, `${code} carries a remedy`).toBeTruthy();
  });

  it('rejects a hallucinated interaction value by naming the accepted ones', () => {
    let thrown: unknown;
    try {
      layoutPvm(allCommon, { interaction: 'split' as never });
    } catch (error) {
      thrown = error;
    }
    expect((thrown as NormalizeError).code).toBe('pvm-interaction-invalid');
    expect((thrown as NormalizeError).suggest).toContain("'in-price', 'separate'");
    const parsed = getChartDefinition('pvm')!.optionsSchema.safeParse({ interaction: 'split' });
    expect(parsed.success).toBe(false);
    expect(JSON.stringify(parsed)).toContain('in-price');
  });

  it('warns without refusing when a positive quantity carries negative revenue', () => {
    const geometry = layoutPvm({
      items: [
        { id: 'a', prior: { qty: 10, revenue: -100 }, current: { qty: 12, revenue: -90 } },
        { id: 'b', prior: { qty: 10, revenue: 500 }, current: { qty: 14, revenue: 750 } },
      ],
    });
    const warning = geometry.warnings.find((w) => w.code === 'pvm-negative-price');
    expect(warning?.severity).toBe('warn');
    expect(warning?.message).toContain('a');
    expect(Math.abs((geometry.derived as PvmDerived).relativeResidual)).toBeLessThanOrEqual(
      Number.EPSILON,
    );
  });

  it('renders an unchanged total and says the effects are offsetting', () => {
    const geometry = layoutPvm({
      items: [
        { id: 'a', prior: { qty: 100, revenue: 1000 }, current: { qty: 50, revenue: 750 } },
        { id: 'b', prior: { qty: 100, revenue: 2000 }, current: { qty: 130, revenue: 2250 } },
      ],
    });
    expect((geometry.derived as PvmDerived).delta).toBe(0);
    const warning = geometry.warnings.find((w) => w.code === 'pvm-zero-net');
    expect(warning?.severity).toBe('info');
    expect(geometry.marks.bars.length).toBeGreaterThan(2);
  });

  it('the reconciliation guard fires on a corrupted effect array', () => {
    const good = decomposePvm(withNewAndLost, 'in-price').derived;
    expect(Math.abs(assertReconciles(good.delta, good.effects))).toBeLessThanOrEqual(
      1e-9 * Math.abs(good.delta),
    );
    const corrupted = good.effects.map((effect) =>
      effect.id === 'mix' ? { ...effect, value: effect.value + 1e-3 } : effect,
    );
    expect(() => assertReconciles(good.delta, corrupted)).toThrowError(/does not reconcile/);
    try {
      assertReconciles(good.delta, corrupted);
    } catch (error) {
      expect((error as NormalizeError).code).toBe('pvm-residual');
      expect((error as NormalizeError).message).toContain(String(good.delta));
    }
  });
});

// Price +4,560 drawn grey beside totals in the accent read as nothing.
describe('pvm effects take their sign colour', () => {
  it('paints a gain and a loss apart unless the theme sets the bridge', () => {
    const fillOf = (geometry: Geometry<object, object>, categoryId: string) => JSON.stringify(geometry.scene.find((node): node is Extract<SceneNode, { t: 'rect' }> => node.t === 'rect' && node.part === 'segment' && node.owner.categoryId === categoryId)?.fill);
    const geometry = laid(0);
    expect([fillOf(geometry, 'price'), fillOf(geometry, 'mix')]).toEqual([expect.stringContaining('good'), expect.stringContaining('bad')]);
  });
});

describe('pvm valueAxis.break', () => {
  it.each([[320, 468], [400, 452], [480, 445], [720, 465], [960, 495]])(
    'fits within the previous whole-axis height at %i px', async (width, redesignHeight) => {
      const { measure } = await import('../src/index');
      const fixture = fixtures.find(entry => entry.id === 'fy-revenue-bridge')!;
      const result = measure({ type: 'pvm', data: fixture.data, options: { ...fixture.options, valueAxis: { break: false }, notes: { show: ['note', 'disclosure'] }, size: { width } } } as never);
      expect(result.refused).toBeUndefined();
      expect(result.geometry!.size.height / redesignHeight - 1).toBeLessThanOrEqual(0.03);
      expect(result.geometry!.scene.some(node => node.part === 'barBreak')).toBe(false);
    },
  );

  // A whole axis spent the plot on two totals and drew the steps as slivers.
  it('breaks by default where the base swamps the steps, and false keeps it whole', async () => {
    const { measure } = await import('../src/index');
    const fixture = fixtures.find((entry) => entry.id === 'fy-revenue-bridge')!;
    const broken = (valueAxis?: object) => {
      const result = measure({ type: 'pvm', data: fixture.data, options: { ...fixture.options, ...(valueAxis ? { valueAxis } : {}), notes: { show: ['note', 'disclosure'] }, size: { width: 720 } } } as never) as { geometry?: Geometry<object, object> };
      expect(result.geometry, JSON.stringify(result).slice(0, 400)).toBeDefined();
      return JSON.stringify(result.geometry!.scene).includes('Value axis broken');
    };
    expect(broken()).toBe(true);
    expect(broken({ break: false })).toBe(false);
    expect(broken({ break: 'auto' })).toBe(true);
  });
});

describe('pvm labels.point and columnOverrides', () => {
  const portfolio = { items: [
    { id: 'core', prior: { qty: 100, revenue: 1000 }, current: { qty: 120, revenue: 1320 } },
    { id: 'addon', prior: { qty: 40, revenue: 400 }, current: { qty: 30, revenue: 330 } },
  ], quantityUnit: 'seats' };
  const draw = (options: object) => {
    const request = resolveChartRequest({ type: 'pvm', data: portfolio, options: { title: 'Bridge', size: { width: 720 }, ...options } });
    return requireGeometry(layoutResolvedRequest(request));
  };
  // Values off must not move into a note, and the marks and claims must keep them.
  it('stops printing the values, with hover and claims intact', () => {
    const on = draw({});
    const off = draw({ labels: { point: false } });
    expect(off.labels.filter((label) => /^(sum|total|segment):/.test(label.id))).toEqual([]);
    expect(off.warnings.map((warning) => warning.code)).not.toContain('values-in-note');
    // A drawn label's text node states its value (display.shows); the marks keep the values.
    const displays = (geometry: typeof on) => geometry.scene.flatMap((node) => (node.display && Object.keys(node.display).some((key) => key !== 'shows') ? [node.display.value] : []));
    expect(displays(off)).toEqual(displays(on));
    const claimIds = (geometry: typeof on) => claimsForChart('pvm', geometry as never).map((claim) => claim.id);
    expect(claimIds(off)).toEqual(claimIds(on));
    expect(off.labels.some((label) => label.id.startsWith('net:'))).toBe(true);
  });
  it('refuses labels: false and every other kind', () => {
    for (const labels of [false, { total: false }]) {
      expect((render({ spec: { type: 'pvm', data: portfolio, options: { title: 'Bridge', labels } }, format: 'svg' } as never).body as any).ok).toBe(false);
    }
  });
  // A vertical pvm has no bands: the key must say so and must not change the form.
  it('warns when it draws vertical', () => {
    const geometry = draw({ columnOverrides: { label: { width: 200 } } });
    expect(geometry.warnings.map((warning) => warning.code)).toContain('option-ignored');
  });
});

// Moving the total inside must free its outside seat without losing the net when an axis break blocks the move.
it('keeps the closing net beside an inside total and above an outside fallback', () => {
  const base = requireGeometry(laid(0, { size: { width: 960, height: 600 }, labelDensity: 'full' }));
  const baselineNet = base.labels.find(label => label.id === 'net:current')!;
  for (const labelPosition of ['center', 'insideBase'] as const) {
    const positioned = requireGeometry(laid(0, { size: { width: 960, height: 600 }, labelDensity: 'full', labelPosition }));
    const total = positioned.labels.find(label => label.id === 'total:current')!;
    const net = positioned.labels.find(label => label.id === 'net:current')!;
    expect(net.hidden).toBeUndefined();
    expect(positioned.plot).toEqual(base.plot);
    expect(positioned.marks).toEqual(base.marks);
    if (total.slot.startsWith('inside')) expect(net.rect.y).toBeCloseTo(baselineNet.rect.y + baselineNet.rect.h + 2);
    else expect(net.rect.y + net.rect.h).toBeLessThan(total.rect.y);
  }
});

// The reading called every printed pvm effect "Not displayed": waterfall drew the step labels and no label named the effect claims.
it('reads each printed effect from its step label', () => {
  const fixture = fixtures.find((item) => item.id === 'fy-revenue-bridge')!;
  const request = resolveChartRequest({ type: 'pvm', data: fixture.data, options: fixture.options as object } as never);
  const geometry = requireGeometry(layoutResolvedRequest(request));
  const effects = claimsForChart('pvm', geometry as never).filter((claim) => claim.id.startsWith('pvm:effect:'));
  expect(effects.length).toBe(5);
  for (const claim of effects) {
    const step = geometry.labels.find((label) => label.id === `sum:${claim.id.slice('pvm:effect:'.length)}`)!;
    expect([claim.output.displayed, claim.nodeId], claim.id).toEqual([step.text, `label:${step.id}`]);
  }
});

// At 320 px the net change ran over the bar before the closing total and 13 px into the page margin.
it('keeps the net change over its own bar and inside the margin on a narrow bridge', () => {
  const item = (id: string, qty: [number, number], revenue: [number, number]) => ({ id, label: id, prior: { qty: qty[0], revenue: revenue[0] }, current: { qty: qty[1], revenue: revenue[1] } });
  const chart = layoutResolvedRequest(resolveChartRequest({ type: 'pvm', data: { quantityUnit: 'units', items: [
    item('A', [100, 120], [500, 660]), item('B', [80, 70], [240, 217]), item('C', [40, 55], [320, 418]), item('D', [0, 20], [0, 90]), item('E', [15, 0], [75, 0]),
  ] }, options: { title: 'Revenue bridge', unit: '$m', size: { width: 320 } } } as never));
  if (chart.refused) throw new Error('refused');
  const net = chart.labels.find((label) => label.id === 'net:current')!;
  const lost = (chart.marks as { bars: { id: string; rect: { x: number; w: number } }[] }).bars.at(-2)!.rect;
  expect(net.lines).toEqual(['+250', '(+22%)']);
  expect(net.rect.x + net.rect.w).toBeLessThanOrEqual(chart.plot.x + chart.plot.w);
  expect(net.rect.x).toBeGreaterThan(lost.x + lost.w);
});

// On a short card the second line of the net change left no room for the step values, and all five disappeared.
it('keeps the net change on one line where a second line costs step values', () => {
  const fixture = fixtures.find((entry) => entry.id === 'dated-revenue-growth')!;
  const chart = layoutResolvedRequest(resolveChartRequest({ type: 'pvm', data: fixture.data, options: { ...fixture.options, size: { width: 375, height: 300 } } } as never));
  if (chart.refused) throw new Error('refused');
  expect(chart.labels.filter((label) => /^(sum|net):/.test(label.id) && label.hidden === undefined)).toHaveLength(6);
});

// A bridge that hides a value looks for more room before it gives the value up. A shortcut in that search skipped the
// layouts that print these values, and they left the chart.
describe('a value without a seat gets the layout that prints it', () => {
  const printed = (spec: unknown) => {
    const chart = layoutResolvedRequest(resolveChartRequest(spec as never));
    if (chart.refused) throw new Error('refused');
    return chart.labels.flatMap((label) => /^(sum|net):/.test(label.id) && label.hidden === undefined ? [label.id] : []).sort();
  };
  const steps = (values: number[]) => values.map((value, i) => ({ id: `s${i}`, label: `Step ${i}`, value }));

  it('lowers the bars of a broken axis for the step values', () => {
    expect(printed({ type: 'waterfall', data: { items: [{ id: 'open', label: 'FY24', type: 'total', value: 1000 },
      ...steps([-62.8, 50.6, -24.9, -43.7, -11.9, -8, 1.3, -22.9, -39.2, -89.5, 33.3]),
      { id: 'sub', label: 'Subtotal', type: 'subtotal' }, { id: 'close', label: 'FY25', type: 'total' }] },
      options: { valueAxis: { break: 'auto' }, size: { width: 311, height: 194 } } })).toEqual(['sum:s0', 'sum:s10', 'sum:s2', 'sum:s4', 'sum:s6', 'sum:s8']);
  });

  it('prints the net change past the plot on one line', () => {
    const item = (id: string, prior: [number, number], current: [number, number]) => ({ id, label: id, prior: { qty: prior[0], revenue: prior[1] }, current: { qty: current[0], revenue: current[1] } });
    expect(printed({ type: 'pvm', data: { items: [item('Legacy', [250, 12000], [140, 252000]), item('Assistants', [0, 0], [500, 7000]), item('Appliance', [2400, 4200], [0, 0])] },
      options: { title: 'Revenue grew: volume and new items added more than adverse mix gave back', unit: '$k', target: 'slide', labelPosition: 'insideBase', size: { width: 833, height: 330 } } })).toContain('net:current');
  });
});
