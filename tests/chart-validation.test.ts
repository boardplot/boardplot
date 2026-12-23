/**
 * src/core/doc/chartValidation.ts: an unknown data key is refused where it
 * sits, with the near miss when there is one. Zod strips unknown keys from a
 * plain object, and a combo series with `type: 'line'` drew as a column
 * without a word.
 */

import { describe, expect, it } from 'vitest';
import { render } from '../src/cli/render';
import { layoutDiagram } from '../src/core/charts/diagram/layout';
import type { GridMarks } from '../src/core/charts/grid/layout';
import { diagramSceneId } from '../src/core/charts/diagram/ids';
import { rectLineDistance, type Rect } from '../src/core/geometry';
import type { DiagramData, DiagramMarks, DiagramOptions, DiagramPolylineRoute } from '../src/core/types/diagram';
import { canDraw, getChartDefinition, layoutResolvedRequest, measure, renderSvg, resolveChartRequest } from '../src/index';
import { getFixtures } from '../src/fixtures';
import { checkedColor } from '../src/core/svg/paint';
import { compositeColor, contrastRatio } from '../src/core/color';
import { emphasisWeight, paintColor, registerTheme, resolveTheme, secondaryFont, themeForWidth } from '../src/core/theme';
import { repaintScene } from '../src/core/repaintGeometry';
import type { SceneNode } from '../src/core/types/scene';
import { tableStylesheet } from '../src/react/tablePresentation';
import { parseJsonPointer, patchApplies, type JsonPatchOperation } from '../src/core/diagnostics/jsonPatch';
import { parseChartSpec } from '../src/react/parseChartSpec';

describe('converted inputs', () => {
  const canonical = { type: 'column', data: { categories: [{ id: '2024', label: '2024' }, { id: 'b' }, { id: 'c' }], series: [{ id: '7', values: [120, -3.5, 1000] }] },
    options: { legend: 'top', variant: 'stacked', sort: { categories: 'desc' }, valueAxis: { show: true, tickStep: 20 } } };
  const input = () => ({ ...canonical, type: 'CoLuMn', data: { ...canonical.data, categories: [{ id: 2024, label: '2024' }, { id: 'b' }, { id: 'c' }], series: [{ id: 7, values: ['120', '-3.5', '1e3'] }] },
    options: { legend: 'Top', variant: 'Stacked', sort: { categories: 'DESC' }, valueAxis: { show: 'TRUE', tickStep: '20' } } });
  const conversions = (body: Record<string, unknown>) => (body.warnings as { code: string; path: string; severity: string; fix: JsonPatchOperation[] }[]).filter(warning => warning.code === 'input-converted');
  const apply = (spec: unknown, fixes: JsonPatchOperation[]): unknown => {
    const copy = structuredClone(spec);
    for (const fix of fixes) {
      expect(patchApplies(copy, [fix])).toBe(true);
      const path = parseJsonPointer(fix.path);
      const parent = path.slice(0, -1).reduce<any>((node, key) => node[key], copy);
      if (fix.op === 'remove') delete parent[path.at(-1)!];
      else if ('value' in fix) parent[path.at(-1)!] = fix.value;
    }
    return copy;
  };

  // Numeric values, ids and enum spellings must draw without making callers rewrite clear input.
  it('converts failed scalar fields with applicable fixes across render, library and React spec validation', async () => {
    const spec = input();
    const sent = structuredClone(spec);
    const result = render({ spec, return: ['svg', 'reading'] }).body;
    expect(result.ok, JSON.stringify(result.errors)).toBe(true);
    const warnings = conversions(result);
    expect(warnings).toHaveLength(11);
    expect(warnings.every(warning => warning.severity === 'info')).toBe(true);
    const fixed = apply(spec, warnings.flatMap(warning => warning.fix));
    expect(fixed).toEqual(canonical);
    expect(conversions(render({ spec: fixed }).body)).toEqual([]);
    expect(spec).toEqual(sent);
    const request = resolveChartRequest(spec as never);
    expect(request.data).toEqual(canonical.data);
    expect(request.options.valueAxis).toMatchObject({ show: true, tickStep: 20 });
    const parsed = await parseChartSpec(spec);
    expect(parsed.request.type).toBe('column');
    expect(parsed.request.data).toEqual(canonical.data);
    expect(parsed.warnings.filter(warning => warning.code === 'input-converted')).toHaveLength(11);
  });

  // The library path warned that "ValueLine" is drawn as "valueLine" but kept the original text, so the line vanished.
  it('draws a library annotation whose kind spelling was converted', () => {
    const request = { type: 'column', data: { categories: ['a', 'b'], series: [{ id: 's', values: [10, 30] }] },
      annotations: [{ kind: 'ValueLine', value: 20, label: 'Target' }] };
    const resolved = resolveChartRequest(request as never);
    expect(resolved.inputWarnings?.some(warning => warning.code === 'input-converted')).toBe(true);
    expect(resolved.annotations[0]).toMatchObject({ kind: 'valueLine', value: 20 });
    const laid = layoutResolvedRequest(resolved);
    expect(laid.refused).toBeFalsy();
    expect(renderSvg(laid as never, resolved.theme)).toContain('Target');
  });

  // Separators, units, excess digits and underflow must never produce a guessed or rounded value.
  it('keeps ambiguous and inexact number strings refused', () => {
    for (const value of ['1,200', '1.234', '1.234,5', '12%', '$5', '5 m', ' ', '0x10', 'Infinity', 'NaN', '.5', '01', '+5', '1234567890123456', '0.1234567890123456', '1e-999', '1e999']) {
      const spec = { ...canonical, data: { categories: ['a'], series: [{ id: 's', values: [value] }] } };
      const result = render({ spec }).body;
      expect(result.ok, value).toBe(false);
      expect((result.errors as { code: string }[])[0]?.code).toBe('invalid-data');
      expect(conversions(result), value).toEqual([]);
    }
    const accepted = { ...canonical, data: { categories: ['a'], series: [{ id: 's', values: [' 1.23456789012345e2 '] }] } };
    expect((resolveChartRequest(accepted as never).data as any).series[0].values).toEqual([Number('1.23456789012345e2')]);
  });

  // Nested panel conversions must repair the panel the author wrote, including aliases.
  it('converts a grid panel type and values at their nested source paths', () => {
    const spec = { type: 'grid', data: { panels: [{ id: 'p', type: 'ProFile', data: { categories: ['a', 'b'], series: [{ id: 's', values: ['120', 90] }] }, options: { legend: 'Top' } }] } };
    const result = render({ spec }).body;
    expect(result.ok, JSON.stringify(result.errors)).toBe(true);
    const warnings = conversions(result);
    expect(warnings.map(warning => warning.path).sort()).toEqual(['/data/panels/0/type', '/data/panels/0/data/series/0/values/0', '/data/panels/0/options/legend'].sort());
    expect(render({ spec: apply(spec, warnings.flatMap(warning => warning.fix)) }).body.ok).toBe(true);
  });

  // Last-year comparisons must use the same numbers and notation as PY while preserving existing aliases.
  it('draws LY as PY and leaves already accepted scenario spellings unchanged', () => {
    const spec = (scenario: string) => ({ type: 'kpi', data: { label: 'Revenue', value: 120, delta: { vs: 100, scenario } } });
    const py = resolveChartRequest(spec('PY') as never);
    for (const alias of ['LY', 'ly']) {
      const resolved = resolveChartRequest(spec(alias) as never);
      expect(resolved.data).toEqual(py.data);
      expect(resolved.inputWarnings).toEqual([expect.objectContaining({ code: 'input-converted', fix: [{ op: 'replace', path: '/charts/0/data/delta/scenario', value: 'PY' }] })]);
      expect(render({ spec: spec(alias) }).body.ok).toBe(true);
    }
    expect(resolveChartRequest(spec('py') as never).inputWarnings).toEqual(py.inputWarnings);
    expect(render({ spec: spec('other') }).body.errors).toEqual([expect.objectContaining({ code: 'invalid-scenario' })]);
  });

  // Enum record keys and tagged option objects must use the same case and scenario conversions as scalar options.
  it('converts enum record keys and discriminator values without overwriting an authored key', () => {
    const data = { categories: ['a', 'b'], series: [{ id: 's', scenario: 'PY', values: [120, 90] }] };
    const spec = { type: 'line', data, options: { scenarioStyle: { ly: { width: 1 } } } };
    const result = render({ spec }).body;
    expect(result.ok, JSON.stringify(result.errors)).toBe(true);
    const warnings = conversions(result);
    expect(warnings).toEqual([expect.objectContaining({ path: '/options/scenarioStyle/ly', fix: [
      { op: 'remove', path: '/options/scenarioStyle/ly' }, { op: 'add', path: '/options/scenarioStyle/PY', value: { width: 1 } },
    ] })]);
    expect((resolveChartRequest(apply(spec, warnings.flatMap(warning => warning.fix)) as never).options as any).scenarioStyle).toEqual({ PY: { width: 1 } });
    expect(render({ spec: { ...spec, options: { scenarioStyle: { LY: { width: 1 }, PY: { width: 2 } } } } }).body.ok).toBe(false);
    const table = { type: 'table', data: { columns: [{ id: 'label', kind: 'rowLabel' }, { id: 'status', kind: 'Status' }], rows: [{ id: 'r', label: 'Item', cells: { status: 'on-track' } }] } };
    const tagged = render({ spec: table }).body;
    expect(tagged.ok, JSON.stringify(tagged.errors)).toBe(true);
    expect(conversions(tagged)).toEqual([expect.objectContaining({ path: '/data/columns/1/kind' })]);
  });
});

describe('design system colours', () => {
  const spec = (fill: string, theme: unknown = 'standard') => ({
    type: 'column', data: { categories: ['a'], series: [{ id: 's', fill, values: [100] }] },
    options: { theme, size: { width: 480, height: 300 }, labelPlacements: { 'point:s:a': 'insideEnd' }, legend: 'none' },
  });
  const svg = (input: unknown): string => {
    const result = render({ spec: input, return: ['svg'] });
    expect(result.body.ok, JSON.stringify(result.body.errors)).toBe(true);
    return result.body.svg as string;
  };

  // Design tokens must draw the same sRGB fill that the engine uses to choose readable label ink.
  it('draws modern colour functions as deterministic sRGB, including alpha and gamut clipping', () => {
    const cases = [
      ['oklch(65% 0.15 270)', '#6c88ea'], ['oklch(50% 0.4 30)', '#fd0000'],
      ['hsl(210 50% 40%)', '#336699'], ['hsl(.5turn, 100%, 50%)', '#00ffff'],
      ['rgb(51 102 153 / 50%)', 'rgba(51,102,153,0.5)'],
      ['rgb(0, 0, 0, 0.2)', 'rgb(0, 0, 0, 0.2)'], ['rgba(51,102,153)', 'rgba(51,102,153)'],
      ['oklch(0 0 none / 4%)', 'rgba(0,0,0,0.04)'],
    ];
    for (const [input, expected] of cases) {
      expect(checkedColor(input!)).toBe(expected);
      const drawing = svg(spec(input!));
      expect(drawing).toContain(`fill="${expected}"`);
      expect(svg(spec(input!))).toBe(drawing);
    }
    const theme = resolveTheme({ preset: 'standard', overrides: { color: { series: ['oklch(65% 0.15 270)'] } } });
    expect(theme.color.series[0]).toBe('#6c88ea');
    const custom = { ...theme, name: 'modern-colour-test', color: { ...theme.color, ink: 'hsl(210 50% 10%)' } };
    registerTheme(custom);
    expect(resolveTheme(custom.name)).toBe(resolveTheme(custom.name));
    expect(Object.isFrozen(custom.color)).toBe(true);
    for (const fill of ['oklch(0 0 none / 4%)', 'hsl(210 50% 20%)']) {
      for (const preset of ['standard', 'standard-dark']) {
        const drawing = svg(spec(fill, preset));
        const ink = drawing.match(/<text\b[^>]*id="[^"]*label:point:s:a"[^>]*fill="([^"]+)"/)?.[1];
        expect(ink).toBeDefined();
        expect(contrastRatio(ink!, compositeColor(fill, resolveTheme(preset).color.background))).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  // A page variable must never change a fill without recalculating its label ink, including table CSS.
  it('bakes required CSS-variable fallbacks on light and dark themes and names the fix for bare variables', () => {
    for (const preset of ['standard', 'standard-dark']) {
      const fill = 'var(--brand, hsl(210 50% 40%))';
      const theme = resolveTheme({ preset, overrides: { color: { series: [fill] }, table: { grounds: { total: fill } } } });
      expect(theme.color.series[0]).toBe('#336699');
      expect(tableStylesheet(theme)).not.toContain('var(--brand');
      const drawing = svg(spec(fill, { preset, overrides: { color: { series: [fill] } } }));
      expect(drawing).toContain('fill="#336699"');
      expect(drawing).not.toContain('var(--brand');
      expect(svg(spec(fill, { preset, overrides: { color: { series: [fill] } } }))).toBe(drawing);
    }
    for (const input of ['var(--brand)', 'var(--brand, currentColor)', 'var(--brand, #123);color:red', 'oklch(from red l c h)', 'oklch(1e999 0 0)', 'hsl(0 1e999% 50%)', 'rgb(1e999 0 0)']) {
      expect(() => checkedColor(input)).toThrow(/fallback|literal/);
    }
    expect(() => resolveTheme({ preset: 'standard', overrides: { color: { ink: 'var(--ink)' } } })).toThrow(/fallback/);
  });

  // A ninth series must name both sides of a repeated colour and give a repair that preserves meaning.
  it('names the series that share an exhausted palette colour', () => {
    const series = Array.from({ length: 9 }, (_, i) => ({ id: `s${i + 1}`, label: `Series ${i + 1}`, values: [20 + i] }));
    const draw = (count: number) => render({ spec: { type: 'column', data: { categories: ['a'], series: series.slice(0, count) }, options: { title: 'Series', size: { width: 1200, height: 600 } } } }).body;
    const warning = (draw(9).warnings as { code: string; message: string; suggest?: string }[]).find(w => w.code === 'series-colour-repeated');
    expect(warning?.message).toContain("'Series 8'");
    expect(warning?.message).toContain("'Series 9'");
    expect(warning?.suggest).toMatch(/Other.*small multiples.*colorRole/);
    expect((draw(8).warnings as { code: string }[]).some(w => w.code === 'series-colour-repeated')).toBe(false);
    const scatter = render({ spec: { type: 'scatter', data: {
      points: series.map((s, i) => ({ id: s.id, group: s.id, x: i + 1, y: i + 2 })),
      groups: series.map(s => ({ id: s.id, label: s.label })),
    }, options: { title: 'Groups', legend: 'top', size: { width: 1200, height: 600 } } } }).body;
    const collision = (scatter.warnings as { code: string; message: string; suggest?: string }[]).find(w => w.code === 'series-indistinguishable');
    expect(collision?.message).toContain("'Series 8'");
    expect(collision?.message).toContain("'Series 9'");
    expect(collision?.suggest).toMatch(/Other.*small multiples.*colorRole/);
    // Band keys are not series: their repair must not lead with series-only advice.
    const bands = getFixtures('bullet').find(f => f.id === 'band-key-labels')!;
    const bandWarning = (render({ spec: { type: 'bullet', data: bands.data, options: bands.options } }).body.warnings as { code: string; suggest?: string }[])
      .find(w => w.code === 'series-indistinguishable');
    expect(bandWarning?.suggest).toMatch(/^use distinct colours, shapes or patterns/);
  });

  // Two highlighted series drew in one accent, so neither the marks nor the key told them apart.
  it.each([['column', 'grouped'], ['column', 'stacked'], ['bar', 'grouped'], ['bar', 'stacked100'], ['mekko', undefined], ['combo', undefined], ['line', 'stacked-area']])('gives each of two highlighted series its own colour (%s %s)', (type, variant) => {
    for (const preset of ['bridge', 'notation-dark']) {
      const { scene } = layoutResolvedRequest(resolveChartRequest({ type, data: { categories: ['a', 'b'], series: ['s0', 's1', 's2', 's3'].map((id, i) => ({ id, label: `Series ${i}`, values: [20 + i, 24 - i] })) },
        options: { ...(variant ? { variant } : {}), legend: 'top', theme: preset, highlight: ['s0', 's2'] } } as never)) as unknown as { scene: { owner?: { seriesId?: string }; fill?: never; t: string }[] };
      const fills = new Map(scene.flatMap((node) => node.owner?.seriesId && node.fill && node.t !== 'text' ? [[node.owner.seriesId, paintColor(resolveTheme(preset), node.fill)] as const] : []));
      expect(new Set(fills.values()).size, preset).toBe(4);
    }
  });

  // A stack draws on color.stack, but it was told that its series share a colour of color.series, or that a colour there is too pale.
  it.each(['column', 'bar'])('judges the colours a stack draws, not the series ramp it leaves unused (%s)', (type) => {
    const codes = (variant: string) => (render({ spec: { type, data: { categories: ['a'], series: Array.from({ length: 5 }, (_, i) => ({ id: `s${i}`, label: `Series ${i}`, values: [20 + i] })) },
      options: { title: 'Series', variant, theme: { preset: 'standard', overrides: { color: { series: ['#0B3D66', '#2F7DB8', '#C9DAEA'] } } } } } }).body.warnings as { code: string }[]).map((w) => w.code);
    expect(codes('stacked').filter((code) => /^series-/.test(code))).toEqual([]);
    expect(codes('grouped')).toEqual(expect.arrayContaining(['series-colour-repeated', 'series-invisible']));
  });
});

describe('actionable input refusals', () => {
  const bar = { type: 'bar', data: { categories: ['a', 'b'], series: [{ id: 's', values: [1, 2] }] }, options: { title: 'Example' } };
  const errors = (spec: unknown) => (render({ spec }).body.errors ?? []) as { code: string; path: string; message: string; suggest?: string }[];
  const architectureNode = (id: string, fields: Partial<DiagramData['nodes'][number]> = {}): DiagramData['nodes'][number] => ({ id, kind: 'step', shape: { kind: 'rectangle' }, label: id, ...fields });
  const architectureLane = { id: 'l', label: 'Layer', orientation: 'horizontal' as const };
  const architectureLanes = { variant: 'architecture', flow: 'lanes' } as const;

  // An unsupported chart name needs a usable chart type or variant in the refusal.
  it('offers an area variant and alternatives for unsupported chart forms', () => {
    const area = errors({ type: 'area', data: {} })[0];
    expect(area).toMatchObject({ code: 'unknown-type', suggest: expect.stringContaining('type line with variant area') });
    for (const [type, alternative] of [['gauge', 'bullet'], ['radar', 'dot'], ['spider', 'dot'], ['control-chart', 'line']]) {
      expect(errors({ type, data: {} })[0]).toMatchObject({ code: 'unknown-type', suggest: expect.stringContaining(`type '${alternative}'`) });
    }
    expect(errors({ type: 'control-chart', data: {} })[0]?.suggest).toContain('options.referenceBands');
  });

  // A donut alias silently drew a solid pie when the caller had omitted the hole size.
  it('warns once when a donut alias has no doughnut option', () => {
    const data = { categories: ['A', 'B'], series: [{ id: 'sales', values: [1, 2] }] };
    const draw = (type: string, doughnut?: number) => render({ spec: { type, data, options: { title: 'Sales mix', doughnut } }, return: ['svg'] }).body;
    const warnings = (body: ReturnType<typeof draw>) => (body.warnings as { code: string }[]).filter(warning => warning.code === 'doughnut-option-missing');
    for (const type of ['donut', 'doughnut']) {
      const result = draw(type);
      expect(result.ok).toBe(true);
      expect(warnings(result)).toMatchObject([{ severity: 'warn', path: '/options/doughnut', suggest: expect.stringContaining('0.55') }]);
      expect(warnings(draw(type, 0))).toEqual([]);
    }
    expect(warnings(draw('pie'))).toEqual([]);
  });

  // A line chart accepts the setting, while a column refusal tells the author how to draw two axes.
  it('accepts a secondary-axis setting on a line and explains the column refusal', () => {
    const data = { categories: ['A', 'B'], series: [{ id: 'sales', axis: 'secondary', values: [1, 2] }] };
    expect(errors({ type: 'line', data })).toEqual([]);
    const error = errors({ type: 'column', data })[0];
    expect(error).toMatchObject({ code: 'invalid-data', path: '/data/series/0/axis' });
    expect(error?.suggest).toContain("type 'combo'");
    expect(error?.suggest).toContain("kind: 'line' or 'area'");
    expect(error?.suggest).toContain("axis: 'secondary'");
  });

  // Architecture metadata and edge labels must stay quieter than node names without losing contrast on solid fills.
  it('sets Brevinth metadata and edge labels in muted secondary type and centres the node text block', () => {
    const data: DiagramData = {
      nodes: [
        architectureNode('gateway', { label: 'Brevinth gateway', secondaryLabel: 'Event intake' }),
        architectureNode('store', { label: 'Event store', secondaryLabel: 'Retained events' }),
      ],
      edges: [{ id: 'send', source: { nodeId: 'gateway' }, target: { nodeId: 'store' }, label: 'Sends events' }],
    };
    const options: DiagramOptions = { variant: 'architecture', highlight: 'gateway', size: { width: 720, height: 300 } };
    const themeRef = { preset: 'standard', overrides: { type: { secondary: { family: 'Geist', size: 11, weight: 600 } } } };
    const input = { type: 'diagram', data, options, theme: themeRef };
    const theme = themeForWidth(resolveChartRequest(input).theme, 720);
    const geometry = measure(input).geometry!;
    const text = (id: string, scene = geometry.scene) => scene.find(node => node.t === 'text' && node.id === `label:${id}`) as Extract<SceneNode, { t: 'text' }>;
    const name = text('node-label:store');
    const metadata = text('secondary-label:store');
    const edge = text('edge-label:send');
    expect(name.font).toEqual({ family: theme.type.family, ...theme.type.label, weight: emphasisWeight(theme) });
    expect(metadata.font).toEqual({ ...secondaryFont(theme), weight: 400 });
    expect(edge.font).toEqual(metadata.font);
    expect(metadata.ink).toMatchObject({ token: 'inkMuted' });
    expect(edge.ink).toEqual({ token: 'inkMuted' });
    expect(edge.lines.join(' ')).toBe('Sends events');
    const primary = geometry.labels.find(label => label.id === 'node-label:store')!;
    const second = geometry.labels.find(label => label.id === 'secondary-label:store')!;
    const node = (geometry.marks.nodes as DiagramMarks['nodes']).find(node => node.id === 'store')!;
    expect(second.hidden).toBeUndefined();
    expect(second.rect.h).toBeCloseTo(metadata.font.size * (metadata.font.lineHeight ?? 1.2), 0);
    expect(second.rect.y - primary.rect.y - primary.rect.h).toBeCloseTo(0.5 * Math.max(4, theme.space.labelPad), 2);
    expect((primary.rect.y + second.rect.y + second.rect.h) / 2).toBeCloseTo(node.rect.y + node.rect.h / 2, 2);
    const rendered = render({ spec: input, return: ['svg'] });
    expect(rendered.body.ok, JSON.stringify(rendered.body.errors)).toBe(true);
    const drawnLabel = (rendered.body.svg as string).match(/<text\b[^>]*id="[^"]*label:secondary-label:store"[^>]*>/)?.[0];
    expect(drawnLabel).toContain(`font-size="${metadata.font.size}"`);
    expect(drawnLabel).toContain('font-weight="400"');
    expect(drawnLabel).toContain(`fill="${paintColor(theme, metadata.ink)}"`);
    for (const preset of ['standard', 'standard-dark']) {
      const active = themeForWidth(resolveChartRequest({ ...input, theme: { ...themeRef, preset } }).theme, 720);
      const repainted = repaintScene(geometry.scene, active);
      const fresh = measure({ ...input, theme: { ...themeRef, preset } }).geometry!;
      expect(paintColor(active, text('secondary-label:store', repainted).ink)).toBe(active.color.inkMuted);
      expect(paintColor(active, text('edge-label:send', repainted).ink)).toBe(active.color.inkMuted);
      const inverse = paintColor(active, text('node-label:gateway', fresh.scene).ink);
      expect(paintColor(active, text('secondary-label:gateway', fresh.scene).ink)).toBe(inverse);
      expect(paintColor(active, text('secondary-label:gateway', repainted).ink)).toBe(inverse);
    }
  });

  // A channel label beside an edge label must leave enough space that the labels do not read as one phrase.
  it('keeps architecture channel and edge labels apart beside their edges', () => {
    const fixture = getFixtures('diagram').find((item) => item.id === 'protected-request')!;
    const options = { ...fixture.options, size: { width: 480 } };
    const geometry = measure({ type: 'diagram', data: fixture.data, options }).geometry!;
    const channel = geometry.labels.find((label) => label.id === 'channel-label:transit')!;
    const response = geometry.labels.find((label) => label.id === 'edge-label:answer')!;
    const theme = themeForWidth(resolveChartRequest({ type: 'diagram', data: fixture.data, options }).theme, 480);
    expect(channel.hidden).toBeUndefined();
    expect(response.hidden).toBeUndefined();
    expect(response.rect.x - channel.rect.x - channel.rect.w).toBeGreaterThanOrEqual(2 * Math.max(4, theme.space.labelPad));
    const edge = (geometry.marks.edges as DiagramMarks['edges']).find((edge) => edge.id === 'answer')!;
    expect(rectLineDistance(response.rect, (edge.route as DiagramPolylineRoute).points)).toBeLessThanOrEqual(2 * Math.max(4, theme.space.labelPad));
  });

  // A policy strip box rounded down to the half pixel ended short of its own text, so the second line was dropped at 320 px.
  it('keeps the second line of a policy strip item at 320 px', () => {
    const data: DiagramData = {
      nodes: [
        architectureNode('audit', { label: 'Audit', secondaryLabel: 'Every request', groupId: 'pol' }),
        architectureNode('gateway', { label: 'Gateway', secondaryLabel: 'Brevinth edge' }),
        architectureNode('orders', { label: 'Orders', secondaryLabel: 'Brevinth core' }),
      ],
      edges: [{ id: 'send', source: { nodeId: 'gateway' }, target: { nodeId: 'orders' } }],
      groups: [{ id: 'pol', title: 'Policy', kind: 'policy' }],
    };
    const result = render({ spec: { type: 'diagram', data, options: { variant: 'architecture', title: 'Every request passes the audit before it reaches an order', size: { width: 320 } } } });
    expect(result.body.ok).toBe(true);
    expect((result.body.warnings as { code: string }[]).map(w => w.code)).not.toContain('diagram-secondary-label-unplaced');
  });

  // An unknown theme colour key must name the supported roles so the caller can repair it.
  it('lists the accepted theme colour keys', () => {
    const [error] = errors({ ...bar, options: { theme: { preset: 'boardroom', overrides: { color: { ink2: '#123456' } } } } });
    expect(error?.suggest).toMatch(/color\.ink2.*color.*ink.*inkMuted/);
  });

  // A unit conflict must name the chart-level field that can cause it.
  it('names options.unit in the unit-conflict repair', () => {
    const [error] = errors({ type: 'combo', data: { categories: ['a'], series: [{ id: 's', kind: 'column', unit: 'USD', values: [2] }] }, options: { unit: 'EUR' } });
    expect(error).toMatchObject({ code: 'unit-conflict', path: '/data/series/0/unit', suggest: expect.stringContaining('options.unit') });
    const [secondary] = errors({ type: 'combo', data: { categories: ['a'], series: [
      { id: 's', kind: 'column', unit: 'EUR', values: [2] },
      { id: 'usd', kind: 'line', axis: 'secondary', unit: 'USD', values: [3] },
      { id: 'count', kind: 'line', axis: 'secondary', unit: 'count', values: [4] },
    ] }, options: { unit: 'EUR', secondaryAxis: { acknowledge: true }, axisTitles: { secondary: 'Other units' } } });
    expect(secondary).toMatchObject({ code: 'unit-conflict', path: '/data/series/2/unit', suggest: expect.stringContaining('secondary series one unit') });
    expect(secondary?.suggest).not.toContain('options.unit');
  });

  // Unlike units on one value axis make grouped and stacked bars or columns unreadable.
  it('refuses conflicting units on bar and column value axes', () => {
    const series = [
      { id: 'reference', role: 'reference', unit: 'USD', values: [9] },
      { id: 'first', unit: 'EUR k', values: [100] },
      { id: 'implicit', values: [20] },
      { id: 'same', unit: 'EURk', values: [10] },
      { id: 'conflict', unit: 'x', values: [2] },
      { id: 'later', unit: '%', values: [3] },
    ];
    const data = { categories: ['a'], series };
    for (const type of ['bar', 'column']) {
      for (const variant of ['grouped', 'stacked']) {
        const options = { variant, sort: { segments: 'reverse' } };
        const result = render({ spec: { type, data, options } }).body;
        expect(result.ok).toBe(false);
        expect(result.errors).toEqual(expect.arrayContaining([expect.objectContaining({
          code: 'unit-conflict', path: '/data/series/4/unit',
          message: expect.stringContaining("series 'conflict'"),
          suggest: expect.stringMatching(/give the series one unit.*own charts/),
        })]));
        const layout = getChartDefinition(type)!.layout(data, options);
        expect(layout.warnings).toEqual(expect.arrayContaining([expect.objectContaining({
          code: 'unit-conflict', severity: 'error', field: ['data', 'series', 4, 'unit'],
        })]));
        const accepted = render({ spec: { type, data: { ...data, series: series.slice(0, 4) }, options: { ...options, unit: 'EURk' } } }).body;
        expect(accepted.ok).toBe(true);
        const chartUnit = render({ spec: { type, data, options: { ...options, unit: 'x' } } }).body;
        expect(chartUnit.ok).toBe(false);
        expect(chartUnit.errors).toEqual(expect.arrayContaining([expect.objectContaining({
          code: 'unit-conflict', path: '/data/series/1/unit', suggest: expect.stringContaining('options.unit'),
        })]));
      }
      expect(render({ spec: { type, data, options: { variant: 'stacked100' } } }).body.ok).toBe(true);
    }
    expect(render({ spec: { type: 'column', data, options: { valueAxis: { percent: true } } } }).body.ok).toBe(true);
    expect(render({ spec: { type: 'bar', data: { categories: ['a'], series: [
      { id: 'range', unit: 'EUR', values: [{ number: 2, range: { low: 1, high: 3 } }] },
    ] }, options: { variant: 'football-field', unit: '%' } } }).body.ok).toBe(true);
    expect(render({ spec: { type: 'bar', data: { categories: ['a'], series: [
      { id: 'low', unit: 'EUR', values: [1] }, { id: 'high', unit: '%', values: [3] },
    ] }, options: { variant: 'tornado', baseValue: 2, tornado: { low: 'low', high: 'high' } } } }).body.ok).toBe(true);
  });

  // Two nodes in one architecture cell have no drawing, so the refusal must name both and the fix.
  it('refuses two architecture nodes in one lane and track', () => {
    const node = (id: string) => ({ id, kind: 'step', shape: { kind: 'rectangle' }, label: id, laneId: 'l', track: 't' });
    expect(() => getChartDefinition('diagram')!.layout({ nodes: [node('a'), node('b')], lanes: [{ id: 'l', label: 'Layer', orientation: 'horizontal' }] }, { variant: 'architecture', flow: 'lanes' }))
      .toThrow(expect.objectContaining({ code: 'diagram-track-conflict', message: expect.stringContaining("'a' and 'b'") }));
  });

  // An ungrouped node without a lane was never placed, so an edge on it crashed the layout.
  it('refuses a lane node without a lane when there is no policy strip', () => {
    const data = { nodes: [architectureNode('a'), architectureNode('b', { laneId: 'l' })], lanes: [architectureLane],
      edges: [{ id: 'e', source: { nodeId: 'a' }, target: { nodeId: 'b' } }] };
    expect(() => getChartDefinition('diagram')!.layout(data, architectureLanes))
      .toThrow(expect.objectContaining({ code: 'invalid-membership', path: 'nodes[a].laneId', suggest: expect.stringContaining('laneId') }));
    const withPolicy = { nodes: [architectureNode('a', { groupId: 'p' }), architectureNode('b', { laneId: 'l' })], lanes: [architectureLane],
      groups: [{ id: 'p', title: 'Policy', kind: 'policy' }] };
    expect(() => getChartDefinition('diagram')!.layout(withPolicy, architectureLanes)).not.toThrow();
  });

  // A callout on an empty lane zone crashed because the zone has no frame.
  it('refuses a callout on an empty zone in lanes flow', () => {
    const data = { nodes: [architectureNode('a', { laneId: 'l' })], lanes: [architectureLane],
      groups: [{ id: 'z', title: 'Zone' }], callouts: [{ id: 'c', target: { groupId: 'z' } }] };
    expect(() => getChartDefinition('diagram')!.layout(data, architectureLanes))
      .toThrow(expect.objectContaining({ code: 'invalid-membership', path: 'callouts[c].target', suggest: expect.stringContaining('add a node') }));
    expect(() => getChartDefinition('diagram')!.layout({ ...data, groups: [{ id: 'z', title: 'Policy', kind: 'policy' }] }, architectureLanes)).not.toThrow();
    expect(() => getChartDefinition('diagram')!.layout({ ...data, nodes: [architectureNode('a')], lanes: [] }, { variant: 'architecture' })).not.toThrow();
  });

  // Every other variant has no panel to draw, so an inset there would vanish without a word.
  it('refuses an inset outside the architecture variant', () => {
    const data = { nodes: [architectureNode('a')], inset: { title: 'Levels', rows: [{ label: 'Loads', value: '3' }] } };
    expect(() => getChartDefinition('diagram')!.layout(data, { variant: 'hierarchy' }))
      .toThrow(expect.objectContaining({ code: 'invalid-membership', path: 'inset' }));
  });

  // The panel moves under the exhibit at narrow widths, and its text must not land on the nodes.
  it('keeps the inset clear of the exhibit at both placements', () => {
    const data = { nodes: [architectureNode('a')], inset: { title: 'Levels', kpis: [{ value: '99%', label: 'On time' }], rows: [{ label: 'Loads', value: '3' }] } };
    for (const width of [960, 480]) {
      const { marks, labels } = layoutDiagram(data, { variant: 'architecture', size: { width } } as DiagramOptions);
      const node = marks.nodes[0]!.rect;
      const inset = labels.filter((label) => label.id.startsWith('inset-label:'));
      expect(inset.filter((label) => !label.hidden)).toHaveLength(5);
      expect(inset.every((label) => label.rect.x >= node.x + node.w || label.rect.y >= node.y + node.h)).toBe(true);
    }
  });

  // A row value wider than the panel left its label no room and ran into the exhibit.
  it('keeps a row label beside a value wider than the inset', () => {
    const data = { nodes: [architectureNode('a')], inset: { title: 'Levels', rows: [{ label: 'Loads', value: '１'.repeat(24) }] } };
    const { labels } = layoutDiagram(data, { variant: 'architecture', size: { width: 960 } } as DiagramOptions);
    const title = labels.find((label) => label.id === 'inset-label:title')!;
    const name = labels.find((label) => label.id === 'inset-label:row:0:label')!;
    const value = labels.find((label) => label.id === 'inset-label:row:0:value')!;
    expect(title.rect.x).toBeGreaterThan(480);
    expect(name.hidden).toBeUndefined();
    expect(value.hidden).toBeUndefined();
    expect(value.rect.x).toBeGreaterThanOrEqual(name.rect.x + name.rect.w);
  });

  // A policy node assigned to a lane was placed outside its policy strip without a warning.
  it('refuses a policy node assigned to a lane', () => {
    const data = { nodes: [architectureNode('p', { groupId: 'policy', laneId: 'l' }), architectureNode('a', { laneId: 'l' })], lanes: [architectureLane],
      groups: [{ id: 'policy', title: 'Policy', kind: 'policy' }] };
    expect(() => getChartDefinition('diagram')!.layout(data, architectureLanes))
      .toThrow(expect.objectContaining({ code: 'invalid-membership', path: 'nodes[p].laneId', suggest: expect.stringContaining('remove laneId') }));
  });

  // A protected lane zone's background covered its inner frame and hid the double border.
  it('draws a protected lane zone frame over its background', () => {
    const data = { nodes: [architectureNode('a', { laneId: 'l', groupId: 'z' })], lanes: [architectureLane], groups: [{ id: 'z', title: 'Zone', protected: true }] };
    const { scene } = layoutDiagram(data, architectureLanes);
    const background = scene.findIndex((item) => item.id === diagramSceneId('group', 'z'));
    const inner = scene.findIndex((item) => item.id === diagramSceneId('protected', 'z'));
    expect(background).toBeGreaterThanOrEqual(0);
    expect(inner).toBeGreaterThan(background);
  });

  // Two callouts on one target overlap and hide one number even on a larger canvas.
  it('refuses repeated callout targets by node, edge and zone', () => {
    const data = { nodes: [architectureNode('same'), architectureNode('b', { groupId: 'same' })],
      groups: [{ id: 'same', title: 'Zone' }], edges: [{ id: 'same', source: { nodeId: 'same' }, target: { nodeId: 'b' } }] };
    const targets = [{ nodeId: 'same' }, { edgeId: 'same' }, { groupId: 'same' }];
    for (const target of targets) {
      const callouts = [{ id: 'one', target }, { id: 'two', target }];
      expect(() => getChartDefinition('diagram')!.layout({ ...data, callouts }, { variant: 'architecture' }))
        .toThrow(expect.objectContaining({ code: 'invalid-membership', path: 'callouts[two].target', suggest: expect.stringContaining('merge the callout text') }));
    }
    const callouts = targets.map((target, index) => ({ id: String(index), target }));
    expect(() => getChartDefinition('diagram')!.layout({ ...data, callouts }, { variant: 'architecture' })).not.toThrow();
  });

  // Two channels with one id emit one scene id twice, which crashes the React renderer.
  it('refuses two diagram channels with one id', () => {
    const node = (id: string) => ({ id, kind: 'step', shape: { kind: 'rectangle' }, label: id });
    const [error] = errors({ type: 'diagram', data: { nodes: [node('a'), node('b')], edges: [{ id: 'e', source: { nodeId: 'a' }, target: { nodeId: 'b' } }],
      channels: [{ id: 'c', edgeIds: ['e'], label: 'One' }, { id: 'c', edgeIds: ['e'], label: 'Two' }] }, options: { variant: 'architecture' } });
    expect(error).toMatchObject({ path: '/data/channels/1/id' });
  });

  // A lane label wider than the plot left no room for nodes, and layout threw a TypeError.
  it('keeps room for nodes beside a long unbroken architecture lane label', () => {
    const layout = layoutDiagram({ nodes: [{ id: 'a', kind: 'step', shape: { kind: 'rectangle' }, label: 'A', laneId: 'l' }], lanes: [{ id: 'l', label: 'W'.repeat(100), orientation: 'horizontal' }] } as DiagramData,
      { variant: 'architecture', flow: 'lanes', size: { width: 600, height: 540 } } as DiagramOptions);
    expect(layout.marks.nodes[0]!.rect.w).toBeGreaterThan(300);
  });

  // A narrow architecture lane hid its zone name and placed a return label closer to another edge.
  it('keeps a zone name and its return label readable', () => {
    const fixture = getFixtures('diagram').find((item) => item.id === 'journey-attribution')!;
    const layout = measure({ type: 'diagram', data: fixture.data, options: { ...fixture.options, size: { width: 480 } }, theme: 'notation' }).geometry!;
    const group = layout.labels.find((label) => label.id === 'group-label:personal');
    expect(group?.text).toBe('Personal data');
    expect(group?.hidden).toBeUndefined();
    const label = layout.labels.find((item) => item.id === 'edge-label:loop')!;
    expect(label.hidden).toBeUndefined();
    const edges = layout.marks.edges as DiagramMarks['edges'];
    const own = edges.find((edge) => edge.id === 'loop')!;
    const other = edges.filter((edge) => edge.id !== 'loop');
    const distance = (edge: typeof own) => rectLineDistance(label.rect, (edge.route as DiagramPolylineRoute).points);
    expect(distance(own)).toBeLessThan(Math.min(...other.map(distance)));
  });

  // Many unlike edges between two nodes pushed their ends past the node sides, and the lines floated.
  it('keeps every architecture edge end on its node', () => {
    const node = (id: string) => ({ id, kind: 'step', shape: { kind: 'rectangle' }, label: id });
    const roles = ['primary', 'secondary', 'muted', 'accent'];
    const edges = roles.flatMap((role) => ['solid', 'dashed', 'dotted', 'solid'].map((dash, index) => ({ id: `${role}${index}`, source: { nodeId: 'a' }, target: { nodeId: 'b' }, role, dash, weight: index === 3 ? 'strong' : 'normal' })));
    const { marks } = layoutDiagram({ nodes: [node('a'), node('b')], edges } as DiagramData, { variant: 'architecture', size: { width: 960, height: 1000 } } as DiagramOptions);
    const [a, b] = marks.nodes.map((item) => item.rect) as [Rect, Rect];
    const on = (point: { x: number; y: number }, rect: Rect) => point.x >= rect.x && point.x <= rect.x + rect.w && point.y >= rect.y && point.y <= rect.y + rect.h;
    for (const edge of marks.edges) {
      const { points } = edge.route as DiagramPolylineRoute;
      expect(on(points[0]!, a)).toBe(true);
      expect(on(points.at(-1)!, b)).toBe(true);
    }
  });

  // Two zones that hold each other have no outer frame, and the parent walk would never end.
  it('refuses a cycle in nested architecture zones', () => {
    const data = { nodes: [{ id: 'a', kind: 'step', shape: { kind: 'rectangle' }, label: 'A', groupId: 'x' }],
      groups: [{ id: 'x', title: 'X', parentId: 'y' }, { id: 'y', title: 'Y', parentId: 'x' }] };
    expect(() => getChartDefinition('diagram')!.layout(data, { variant: 'architecture' }))
      .toThrow(expect.objectContaining({ code: 'diagram-group-cycle' }));
  });

  // A mistyped highlight would mute the whole exhibit and emphasize nothing.
  it('refuses a highlight id that names no node or edge', () => {
    const data = { nodes: [{ id: 'a', kind: 'step', shape: { kind: 'rectangle' }, label: 'A' }] };
    expect(() => getChartDefinition('diagram')!.layout(data, { variant: 'architecture', highlight: 'nope' }))
      .toThrow(expect.objectContaining({ code: 'invalid-membership', message: expect.stringContaining("'nope'") }));
  });

  // A self-loop or a zone end that floats off its target claims a link the diagram does not have.
  it('ends a self-loop on its node and a zone edge on the frame', () => {
    const node = (id: string, groupId?: string) => ({ id, kind: 'step', shape: { kind: 'rectangle' }, label: id, groupId });
    const edges = [{ id: 'loop', source: { nodeId: 'a' }, target: { nodeId: 'a' } }, { id: 'zone', source: { nodeId: 'a' }, target: { groupId: 'z' } }];
    const { marks } = layoutDiagram({ nodes: [node('a'), node('b', 'z')], groups: [{ id: 'z', title: 'Zone' }], edges } as DiagramData, { variant: 'architecture', size: { width: 960, height: 500 } } as DiagramOptions);
    const a = marks.nodes.find((item) => item.id === 'a')!.rect;
    const frame = marks.groups[0]!.bounds;
    const on = (point: { x: number; y: number }, rect: Rect) => point.x >= rect.x && point.x <= rect.x + rect.w && point.y >= rect.y && point.y <= rect.y + rect.h;
    const points = (id: string) => (marks.edges.find((edge) => edge.id === id)!.route as DiagramPolylineRoute).points;
    expect(on(points('loop')[0]!, a) && on(points('loop').at(-1)!, a)).toBe(true);
    expect(points('zone').at(-1)!.x).toBe(frame.x);
  });

  // The key must show what the nodes wear, and architecture draws structural nodes on the background.
  it('keys architecture nodes with the paints they wear', () => {
    const node = (id: string, role: string) => ({ id, kind: 'step', shape: { kind: 'rectangle' }, label: id, role });
    const layout = layoutDiagram({ nodes: [node('a', 'primary'), node('b', 'secondary')], key: [{ role: 'primary', label: 'One' }, { role: 'secondary', label: 'Two' }] } as DiagramData, { variant: 'architecture' } as DiagramOptions);
    const swatches = layout.scene.filter((item) => item.part === 'swatch');
    expect(swatches.map((item) => (item as { pattern?: string }).pattern)).toEqual(['hollow', 'hollow']);
  });

  // A diagram kind refused by its variant must name the kinds that variant can place.
  it('lists the node kinds accepted by the diagram variant', () => {
    const [error] = errors({ type: 'diagram', data: { nodes: [{ id: 'n', kind: 'step', shape: { kind: 'rectangle' }, label: 'A', laneId: 'l' }], lanes: [{ id: 'l', label: 'Phase', orientation: 'vertical' }] }, options: { variant: 'customer-journey' } });
    expect(error).toMatchObject({ code: 'invalid-diagram-kind', path: '/data/nodes/0/kind', message: expect.stringContaining('painPoint'), suggest: expect.stringContaining('painPoint') });
    expect(() => getChartDefinition('diagram')!.layout({ nodes: [
      { id: 'ok', kind: 'painPoint', shape: { kind: 'rectangle' }, label: 'A', laneId: 'l', order: 1 },
      { id: 'bad', kind: 'step', shape: { kind: 'rectangle' }, label: 'B', laneId: 'l', order: 0 },
    ], lanes: [{ id: 'l', label: 'Phase', orientation: 'vertical' }] }, { variant: 'customer-journey' }))
      .toThrow(expect.objectContaining({ segments: ['data', 'nodes', 1, 'kind'] }));
  });

  // The old table preset name must point to variant rather than the unrelated theme field.
  it('points a table preset to variant', () => {
    const { body } = render({ spec: { type: 'table', data: { columns: [{ id: 'name', kind: 'rowLabel' }], rows: [{ id: 'r', cells: { name: 'A' } }] }, options: { preset: 'steering' } } });
    expect(body.errors ?? []).toEqual([]);
    expect(body.warnings).toContainEqual(expect.objectContaining({ code: 'option-deprecated', path: '/options/preset', fix: [
      { op: 'remove', path: '/options/preset' }, { op: 'add', path: '/options/variant', value: 'steering' },
    ] }));
  });

  // A malformed union cell needs one error describing valid shapes, not missing fields from every branch.
  it('describes the accepted union cell shapes in one refusal', () => {
    const found = errors({ ...bar, data: { ...bar.data, series: [{ id: 's', values: [{ value: 48, format: '0' }, 2] }] } });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ path: '/data/series/0/values/0', message: expect.stringContaining('categoryId') });
    expect(found[0]?.message).toContain('date');
    expect(found[0]?.message).toContain('number');
    expect(found[0]?.message).toContain('example');
    const wrongNumber = errors({ ...bar, data: { ...bar.data, series: [{ id: 's', values: [{ number: 'bad' }, 2] }] } });
    expect(wrongNumber).toHaveLength(1);
    expect(wrongNumber[0]?.path).toBe('/data/series/0/values/0/number');
  });

  // An unrecognized dimswitch format must refuse at its authored field before compile runs.
  it('validates the dimswitch measure format before layout', () => {
    const [error] = errors({ type: 'dimswitch', data: {
      dimension: { label: 'Group', total: { id: 'total', label: 'Total' }, members: [], headline: ['n'] },
      measures: [{ id: 'n', label: 'Count', value: { field: 'n' }, format: 'abc' }],
      periods: [{ id: 'range', label: 'Range', kind: 'range' }, { id: 'prior', label: 'Prior', kind: 'prior' }, { id: 'p', label: 'Period' }],
      facts: ['range', 'prior', 'p'].map(periodId => ({ memberId: 'total', periodId, sums: { n: 2 } })),
    } });
    expect(error).toMatchObject({ code: 'invalid-format', path: '/data/measures/0/format', suggest: expect.stringContaining('example') });
  });

  // The library request path must reject malformed data before a caller can pass it to layout.
  // Options that hold themselves overflowed the stack, so canDraw threw a RangeError instead of answering.
  it('refuses a self-referencing options object', () => {
    const data = { categories: [{ id: 'a', label: 'A' }], series: [{ id: 's', label: 'S', values: [1] }] };
    const options: Record<string, unknown> = { title: 'T' };
    options.self = options;
    expect(canDraw({ type: 'column', data, options })).toMatchObject({ ok: false, code: 'circular-reference' });
  });

  it('validates library requests and returns the same refusal from canDraw', () => {
    const request = { type: 'waterfall', data: { items: [null] } };
    expect(() => resolveChartRequest(request as never)).toThrow(expect.objectContaining({ code: 'invalid-data', path: '/charts/0/data/items/0' }));
    expect(canDraw(request as never)).toMatchObject({ ok: false, code: 'invalid-data' });
    // Runtime validation must keep the library's existing support for model getters.
    class Model {
      get categories() { return ['a']; }
      get series() { return [{ id: 's', values: [2] }]; }
    }
    expect(canDraw({ type: 'bar', data: new Model() })).toMatchObject({ ok: true });
  });
});

describe('unknown data keys', () => {
  it('refuses a combo series type with the key path and a rename to kind', () => {
    const body = render({ spec: {
      type: 'combo',
      data: { categories: ['a', 'b'], series: [{ id: 'rev', values: [1, 2] }, { id: 'margin', type: 'line', values: [3, 4] }] },
      options: { title: 'Margin holds' },
    } }).body as { ok: boolean; errors: { code: string; path: string; message: string; suggest?: string }[] };
    expect(body.ok).toBe(false);
    expect(body.errors).toHaveLength(1);
    expect(body.errors[0]).toMatchObject({ code: 'invalid-data', path: '/data/series/1/type', suggest: "Rename 'type' to 'kind'." });
    expect(body.errors[0]!.message).toContain('try: kind');
  });

  // A label beside a keyed value was refused without naming the rich value form, and an options-level valueKind was sent to 'annotations'.
  it('names the rich value form for a label beside value, and the series for an options-level valueKind', () => {
    const errors = (data: unknown, options: object = {}) => (render({ spec: { type: 'line', data, options: { title: 'Lines', ...options } } }).body as { errors: { path: string; message: string; suggest?: string }[] }).errors;
    const keyed = { categories: ['a', 'b'], series: [{ id: 's', values: [{ categoryId: 'a', value: 1, label: 'peak' }, { categoryId: 'b', value: 2 }] }] };
    expect(errors(keyed)[0]).toMatchObject({ path: '/data/series/0/values/0/label', message: expect.stringContaining('value: { number, label }') });
    const fractions = { categories: ['a', 'b'], series: [{ id: 's', values: [0.1, 0.2] }] };
    expect(errors(fractions, { valueKind: 'fraction' })[0]).toMatchObject({ path: '/options/valueKind', suggest: expect.stringContaining('data.series[].valueKind') });
  });

  // An object for a number-or-null field answered "expected an object; got object".
  it('names the types of a number-or-null field that gets an object', () => {
    const { errors } = render({ spec: { type: 'pareto', data: { items: [{ id: 'a', label: 'A', value: { number: 1 } }, { id: 'b', label: 'B', value: 2 }] } } }).body as { errors: { path: string; message: string }[] };
    expect(errors[0]).toMatchObject({ path: '/data/items/0/value', message: expect.stringContaining('expected number | null; got object') });
  });

  // A record with fixed keys (status labels) and a computed column read as keyless or as every column kind, so the error named neither 'pending' nor 'calc'.
  it('lists the keys a fixed-key record and a tagged union branch take', () => {
    const errors = (column: object) => (render({ spec: { type: 'table', data: {
      columns: [{ id: 'name', kind: 'rowLabel' }, { id: 'a', kind: 'value' }, column],
      rows: [{ id: 'r', cells: { name: 'R', a: 1, s: 'done' } }],
    }, options: { title: 'Table' } } }).body as { errors: { path: string; message: string; suggest?: string }[] }).errors;
    expect(errors({ id: 's', kind: 'status', labels: { pendin: 'Learning' } })).toContainEqual(expect.objectContaining({
      path: '/data/columns/2/labels/pendin', suggest: "Rename 'pendin' to 'pending'.", message: expect.stringContaining('known keys: on-track, at-risk, off-track, done, pending'),
    }));
    expect(errors({ id: 's', kind: 'computed', formula: { op: 'abs', of: { ref: 'a' } } })).toContainEqual(expect.objectContaining({
      path: '/data/columns/2/formula', suggest: "Rename 'formula' to 'calc'.", message: expect.not.stringContaining('wrap'),
    }));
  });

  // options.stack on a panel grid switched to the metric-stack schema and refused data it never meant to read, with no word about the option.
  it('refuses a mode option on data of another form with one error at the option', () => {
    const body = render({ spec: { type: 'grid', data: { panels: [{ id: 'p', type: 'column', data: { categories: ['a'], series: [{ id: 's', values: [1] }] } }] },
      options: { title: 'Grid', stack: { heights: [100, 50] } } } }).body as { errors: { path: string; message: string; suggest?: string }[] };
    expect(body.errors).toHaveLength(1);
    expect(body.errors[0]).toMatchObject({ path: '/options/stack', message: expect.stringContaining('no categories, measures'), suggest: expect.stringContaining('Use rows for proportional heights') });
  });

  // Metric-stack data without options.stack was refused once per field with "Choose either ; do not combine branch fields."
  it('names the missing mode option on data of its form, and lists the known keys of a stray one', () => {
    const errors = (data: object) => (render({ spec: { type: 'grid', data, options: { title: 'Grid' } } }).body as { errors: { path: string; message: string; fix?: object[] }[] }).errors;
    const stack = errors({ categories: [{ id: 'a' }], measures: [{ id: 'm', label: 'M', values: [1] }], panels: [{ id: 'p', type: 'column', title: 'P', measure: { sum: ['m'] }, readout: 'change' }] });
    expect(stack).toHaveLength(1);
    expect(stack[0]).toMatchObject({ path: '/options/stack', message: expect.stringContaining('needs options.stack'), fix: [{ op: 'add', path: '/options/stack', value: {} }] });
    const stray = errors({ panels: [{ id: 'p', type: 'column', unit: '%', data: { categories: ['a'], series: [{ id: 's', values: [1] }] } }] });
    expect(stray[0]).toMatchObject({ path: '/data/panels/0/unit', message: expect.stringContaining('known keys: id, type') });
  });
});

// A table column without kind gave zod's "Invalid discriminator value", which names neither the field nor where it goes.
describe('a discriminated union with no matching branch', () => {
  it('names the field and its allowed values', () => {
    const body = render({ spec: { type: 'table', data: { columns: [{ id: 'name' }], rows: [{ id: 'a', cells: { name: 'A' } }] }, options: { title: 'Table' } } }).body as { errors: { path: string; message: string }[] };
    expect(body.errors[0]).toMatchObject({ path: '/data/columns/0/kind', message: expect.stringMatching(/^data\.columns\.0\.kind: kind must be one of 'rowLabel', 'value', /) });
  });
});

describe('bartable data', () => {
  const errors = (mutate: (data: any) => void) => {
    const data = {
      categories: [{ id: 'a' }, { id: 'b' }],
      series: [{ id: 'run' }, { id: 'grow' }],
      columns: [{ id: 'n', values: [1, 2] }],
      panels: [{ id: 'p', values: { run: [1, 2], grow: [3, 4] }, ends: [{ low: 1, high: 2 }, null] }],
    };
    mutate(data);
    return (render({ spec: { type: 'bartable', data, options: { title: 'Rows' } } }).body as { errors: { path: string; message: string }[] }).errors;
  };

  it('refuses an inverted range, a key that names no segment and a column of the wrong length where they sit', () => {
    expect(errors((data) => { data.panels[0].ends[0] = { low: 5, high: 2 }; })[0]).toMatchObject({ path: '/data/panels/0/ends/0/low', message: expect.stringContaining('range-inverted') });
    expect(errors((data) => { data.panels[0].values.other = [1, 2]; })[0]).toMatchObject({ path: '/data/panels/0/values/other' });
    expect(errors((data) => { data.columns[0].values = [1]; })[0]).toMatchObject({ path: '/data/columns/0/values' });
  });

  it('refuses a range below zero: the segments fill the bar to its low end', () => {
    expect(errors((data) => { data.panels[0].ends[0] = { low: -1, high: 2 }; })[0]).toMatchObject({ path: '/data/panels/0/ends/0/low', message: expect.stringContaining('zero') });
  });

  it('refuses a range whose segments sum to zero: nothing splits its low end', () => {
    expect(errors((data) => { data.panels[0].values = { run: [0, 2], grow: [0, 4] }; })[0]).toMatchObject({ path: '/data/panels/0/ends/0', message: expect.stringContaining('range-without-split') });
  });

  it('refuses __range as a segment id: the key gives it to the range extension', () => {
    expect(errors((data) => { data.series[0].id = '__range'; data.panels[0].values = { __range: [1, 2], grow: [3, 4] }; })[0]).toMatchObject({ path: '/data/series/0/id', message: expect.stringContaining('range entry') });
  });

  it('refuses __total as a row id: records and hover give it to the Total row', () => {
    expect(errors((data) => { data.categories[1].id = '__total'; })[0]).toMatchObject({ path: '/data/categories/1/id', message: expect.stringContaining('Total row') });
  });
});

describe('waterfall data', () => {
  it('refuses __total as a segment id: a total bar names its own segment so, and its record then claimed the whole total', () => {
    const body = render({ spec: { type: 'waterfall', data: { items: [
      { id: 'q1', segments: [{ id: '__total', value: 5 }, { id: 'other', value: 3 }] },
      { id: 'end', type: 'total' },
    ] }, options: { title: 'Bridge' } } }).body as { errors: { path: string }[] };
    expect(body.errors[0]).toMatchObject({ path: '/data/items/0/segments/0/id' });
  });
});

describe('a theme given as preset and overrides', () => {
  it('reports only the findings the overrides add, not the ones the preset carries', () => {
    const spec = (overrides: object) => ({ type: 'column', data: { categories: ['a', 'b'], series: [{ id: 's', values: [1, 2] }] },
      options: { theme: { preset: 'notation', overrides } } });
    const codes = (overrides: object) => (render({ spec: spec(overrides) }).body.warnings as { code: string }[]).map((warning) => warning.code);
    // notation carries series-similar by itself; the preset tests own it.
    expect(codes({ legend: { auto: true } })).not.toContain('series-similar');
    expect(codes({ color: { highlight: '#E2564A', bad: '#E2564A' } })).not.toContain('highlight-bad-similar');
    expect(codes({ color: { series: ['#FEFEFE', '#336699', '#663399'] } })).toContain('series-invisible');
  });
});

describe('ignored options', () => {
  // A shared options block must survive a type switch.
  it('draws with unused settings removed and keeps number and scale refusals', () => {
    const data = { categories: ['First', 'Second', 'Third'], series: [{ id: 'north', label: 'North', values: [10, 16, 12] }] };
    const draw = (type: string, options: object, chartData: unknown = data) => render({ spec: { type, data: chartData, options }, return: ['svg'] }).body;
    const ignored = (body: ReturnType<typeof draw>) => (body.warnings as { code: string; severity: string; path: string; fix?: unknown }[])
      .filter(warning => warning.code === 'option-ignored');
    const ignoredOptions = { sort: { categories: 'desc' }, topN: { n: 1 }, bandFraction: 0.4 };
    const lineOptions = { ...ignoredOptions, animate: true, debug: true, secondaryAxis: { acknowledge: true } };
    const untouched = structuredClone(lineOptions);
    const line = draw('line', lineOptions);
    expect(line.ok, JSON.stringify(line.errors)).toBe(true);
    expect(ignored(line)).toHaveLength(3);
    for (const key of Object.keys(ignoredOptions)) {
      expect(ignored(line)).toContainEqual(expect.objectContaining({ severity: 'warn', path: `/options/${key}`, fix: [{ op: 'remove', path: `/options/${key}` }] }));
    }
    const retired = (line.warnings as { code: string }[]).filter(warning => warning.code === 'option-deprecated');
    expect(retired).toMatchObject(['animate', 'debug', 'secondaryAxis/acknowledge'].map(path => ({
      severity: 'warn', path: `/options/${path}`, fix: [{ op: 'remove', path: `/options/${path}` }],
    })));
    expect(line.svg).toBe(draw('line', {}).svg);
    expect(lineOptions).toEqual(untouched);

    const pie = draw('pie', { valueAxis: { show: false } });
    expect(pie.ok, JSON.stringify(pie.errors)).toBe(true);
    expect(ignored(pie)).toMatchObject([{ severity: 'info', path: '/options/valueAxis/show', fix: [{ op: 'remove', path: '/options/valueAxis/show' }] }]);
    const scale = draw('pie', { valueAxis: { min: 0 } });
    expect(scale.ok).toBe(false);
    expect(scale.errors).toContainEqual(expect.objectContaining({ code: 'invalid-options', path: '/options/valueAxis' }));
    const gridData = { panels: [{ id: 'share', type: 'pie', data, options: { valueAxis: { show: false } } }] };
    const grid = draw('grid', {}, gridData);
    expect(grid.ok, JSON.stringify(grid.errors)).toBe(true);
    expect(ignored(grid)).toMatchObject([{ severity: 'info', path: '/data/panels/0/options/valueAxis/show' }]);
    expect(grid.svg).toBe(draw('grid', {}, { panels: [{ ...gridData.panels[0], options: {} }] }).svg);

    const boxData = { groups: [{ id: 'north', label: 'North', observations: [2, 4, 6, 8, 10, 12] }] };
    for (const [type, chartData] of [['slope', { ...data, categories: ['2024', '2025'], series: [{ id: 'north', label: 'North', values: [10, 12] }] }], ['box', boxData]] as const) {
      const result = draw(type, { legend: 'none' }, chartData);
      expect(result.ok, JSON.stringify(result.errors)).toBe(true);
      expect(ignored(result)).toMatchObject([{ severity: 'info', path: '/options/legend' }]);
    }

    for (const type of ['bar', 'column']) {
      const stack = draw(type, { variant: 'stacked', valueLabels: 'last' });
      expect(stack.ok, JSON.stringify(stack.errors)).toBe(true);
      expect(ignored(stack)).toMatchObject([{ severity: 'warn', path: '/options/valueLabels', fix: [{ op: 'remove', path: '/options/valueLabels' }] }]);
      expect(stack.svg).toBe(draw(type, { variant: 'stacked' }).svg);
    }
  });

  it('ignores none and auto on slope with the remove patch and keeps the values that draw a key', () => {
    const body = (legend: unknown) => render({ spec: { type: 'slope', data: {
      categories: ['2024', '2025'], series: [{ id: 'a', label: 'North', values: [10, 12] }, { id: 'b', label: 'South', values: [8, 7] }],
    }, options: { title: 'Share', legend } } }).body;
    for (const legend of ['none', 'auto']) {
      const result = body(legend);
      expect(result.ok, JSON.stringify(result.errors)).toBe(true);
      expect(result.warnings).toContainEqual(expect.objectContaining({ code: 'option-ignored', severity: 'info', path: '/options/legend', fix: [{ op: 'remove', path: '/options/legend' }] }));
    }
    for (const legend of ['top', 'bottom', 'right', 'left', { position: 'top' }]) expect(body(legend).ok).toBe(true);
  });
});

describe('edge inputs that draw', () => {
  const body = (spec: unknown) => render({ spec }).body as { ok: boolean; errors?: { code: string; message: string }[] };
  // An unsupported highlight must warn without muting the chart or changing a valid series highlight.
  it.each(['line', 'area', 'stacked-area', 'stacked100-area', 'bump', 'slope', 'fan'] as const)('ignores unsupported highlights on %s', (variant) => {
    const type = variant === 'slope' ? 'slope' : 'line';
    const data = { categories: ['a', 'b'], series: [
      { id: 'first', values: [12, 18] }, { id: 'second', values: variant === 'fan' ? [5, 10] : [20, 15] },
      ...(variant === 'fan' ? [{ id: 'upper', values: [22, 25] }] : []),
      { id: 'reference', role: 'reference', values: [16, 16] },
    ] };
    const lay = (highlight?: string | string[]) => {
      const request = resolveChartRequest({ type, data, options: {
        size: { width: 720, height: 400 }, ...(type === 'line' ? { variant: variant === 'fan' ? 'line' : variant } : {}),
        ...(variant === 'fan' ? { fan: { of: 'first', bands: [{ low: 'second', high: 'upper', label: 'Range' }] } } : {}),
        ...(highlight === undefined ? {} : { highlight }),
      } } as never);
      const result = layoutResolvedRequest(request);
      if (result.refused) throw new Error(JSON.stringify(result.warnings));
      return result;
    };
    const plain = lay();
    const selected = lay('first');
    expect(selected.scene).not.toEqual(plain.scene);
    for (const id of ['missing-id', 'a', 'reference']) {
      for (const valid of [false, true]) {
        const result = lay(valid ? ['first', id, id] : id);
        const expected = valid ? selected : plain;
        expect(result.warnings.filter(warning => warning.code === 'highlight-unknown-id')).toEqual([
          expect.objectContaining({ severity: 'warn', field: ['options', 'highlight'] }),
        ]);
        expect(result.scene).toEqual(expected.scene);
        expect(result.marks).toEqual(expected.marks);
      }
    }
  });
  // An unsupported panel highlight must not change the shared series colours of any grid panel.
  it.each(['line', 'slope'] as const)('ignores unsupported highlights in a %s grid', (type) => {
    const data = { categories: ['a', 'b'], series: [
      { id: 'first', values: [12, 18] }, { id: 'second', values: [20, 15] },
      { id: 'reference', role: 'reference', values: [16, 16] },
    ] };
    const lay = (highlight?: string | string[]) => {
      const request = resolveChartRequest({ type: 'grid', data: { panels: [
        { id: 'left', type, row: 0, column: 0, data, options: highlight === undefined ? {} : { highlight } },
        { id: 'right', type, row: 0, column: 1, data: { ...data, series: [...data.series].reverse() } },
      ] }, options: { columns: 2, size: { width: 960, height: 600 } } } as never);
      const result = layoutResolvedRequest(request);
      if (result.refused) throw new Error(JSON.stringify(result.warnings));
      return result;
    };
    const plain = lay();
    const selected = lay('first');
    expect(selected.scene).not.toEqual(plain.scene);
    for (const id of ['missing-id', 'a', 'reference']) {
      for (const valid of [false, true]) {
        const result = lay(valid ? ['first', id, id] : id);
        const expected = valid ? selected : plain;
        expect(result.warnings.filter(warning => warning.code === 'highlight-unknown-id')).toEqual([
          expect.objectContaining({ severity: 'warn' }),
        ]);
        expect(result.scene).toEqual(expected.scene);
        expect((result.marks.panels as GridMarks['panels']).map(panel => panel.chart!.geometry.marks)).toEqual(
          (expected.marks.panels as GridMarks['panels']).map(panel => panel.chart!.geometry.marks),
        );
      }
    }
  });
  // A series that draws nothing must warn when highlighted, so authors know their selection has no visible target.
  it.each(['bump focus', 'all-null'] as const)('warns for a highlight excluded by %s', (exclusion) => {
    const data = { categories: ['a', 'b'], series: [
      { id: 'first', values: [12, 18] },
      { id: 'second', values: exclusion === 'all-null' ? [null, null] : [20, 15] },
    ] };
    for (const highlight of ['second', ['first', 'second', 'second']]) {
      const request = resolveChartRequest({ type: 'line', data, options: {
        size: { width: 960, height: 600 }, highlight,
        ...(exclusion === 'bump focus' ? { variant: 'bump', bump: { focus: ['first'] } } : {}),
      } } as never);
      const result = layoutResolvedRequest(request);
      if (result.refused) throw new Error(JSON.stringify(result.warnings));
      expect(result.warnings.filter(warning => warning.code === 'highlight-unknown-id')).toEqual([
        expect.objectContaining({ severity: 'warn', field: ['options', 'highlight'] }),
      ]);
    }
  });
  // Blank series names gave an internal 'invalid SVG numeric' error in every chart with a series key.
  it('draws a series key whose names are blank', () => {
    for (const type of ['column', 'scatter', 'treemap'] as const) {
      const spec = JSON.parse(JSON.stringify(getFixtures(type)[0]!)) as { data: { series?: { label?: string }[] }; options?: object };
      for (const series of spec.data.series ?? []) series.label = ' ';
      expect(body({ type, data: spec.data, options: spec.options }), type).toMatchObject({ ok: true });
    }
  });
  // bandFraction 1 divided the target air by a zero gap and gave a layout error.
  it('draws a bullet whose band fills the row', () => {
    const fixture = getFixtures('bullet')[0]!;
    expect(body({ type: 'bullet', data: fixture.data, options: { ...fixture.options, bandFraction: 1 } })).toMatchObject({ ok: true });
  });
});

describe('label content parts', () => {
  // A part no chart reads passed validation and the chart drew no labels, with no word why.
  it('draws the number for value, drops a part no chart reads, and names the four parts', () => {
    const spec = (point: string[]) => ({ type: 'column', data: {
      categories: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }],
      series: [{ id: 's', label: 'Sales', values: [10, 20] }] },
      options: { title: 'Sales by group', labels: { point } } });
    const draw = (point: string[]) => render({ spec: spec(point), return: ['svg'] }).body;
    const named = draw(['value']);
    const printsValues = (svg: unknown) => ['>10<', '>20<'].every(text => String(svg).includes(text));
    expect(printsValues(named.svg)).toBe(true);
    expect(named.warnings).toContainEqual(expect.objectContaining({ code: 'option-deprecated',
      message: "options.labels.point has 'value', which is not a label part. The parts are absolute, percent, category and series.",
      fix: [{ op: 'test', path: '/options/labels/point', value: ['value'] }, { op: 'replace', path: '/options/labels/point', value: ['absolute'] }] }));
    const unread = draw(['bogus']);
    expect(printsValues(unread.svg)).toBe(true);
    expect(unread.warnings).toContainEqual(expect.objectContaining({ fix: [{ op: 'remove', path: '/options/labels/point' }] }));
  });
});

// Unsupported variants must refuse the new option in direct layouts as well as schema-backed entry points.
it('refuses label positions that a variant cannot draw', () => {
  const data = { categories: [{ id: 'a' }, { id: 'b' }], series: [
    { id: 'value', values: [80, 60] }, { id: 'ref', role: 'reference', values: [70, 65] },
  ] };
  for (const [type, options] of [
    ['bar', { variant: 'tornado', labelPosition: 'center' }],
    ['variance', { variant: 'relative', variance: { vs: 'ref' }, labelPosition: 'center' }],
    ['column', { variant: 'stacked', labelPosition: 'outsideEnd' }],
  ] as const) {
    const definition = getChartDefinition(type)!;
    expect(() => definition.layout(definition.normalize(data), { ...definition.defaults, ...options } as never))
      .toThrow(expect.objectContaining({ code: 'label-position-unsupported', path: 'options.labelPosition', suggest: expect.stringContaining('auto') }));
  }
});

// Top-level chart and grid-panel annotations skipped the chart type's own annotation rules, so an over-long gantt badge drew; a type without annotations must keep drawing them as before.
it('enforces per-type annotation rules with working fixes at chart and grid-panel roots', () => {
  const ganttData = { rows: [
    { id: 'r1', label: 'Design', items: [{ id: 'd1', kind: 'bar', start: '2027-03-01', end: '2027-03-12', label: 'Sketches' }] },
    { id: 'r2', label: 'Build', items: [{ id: 'b1', kind: 'bar', start: '2027-03-15', end: '2027-04-02', label: 'Prototype' }] },
  ] };
  const catData = { categories: ['a', 'b'], series: [{ id: 's', values: [10, 20] }] };
  const diagram = getFixtures('diagram')[0]!;
  const badge = [{ id: 'e1', kind: 'event', at: 'b1', label: 'Release', labelPlacement: 'badge' }];
  const patch = (spec: unknown, fix: JsonPatchOperation[]) => {
    const copy = structuredClone(spec);
    expect(patchApplies(copy, fix)).toBe(true);
    for (const op of fix) {
      if (op.op === 'test') continue;
      const keys = parseJsonPointer(op.path);
      const parent = keys.slice(0, -1).reduce<Record<string, unknown>>((node, key) => node[key] as Record<string, unknown>, copy as Record<string, unknown>);
      if (op.op === 'remove') delete parent[keys.at(-1)!];
      else if ('value' in op) parent[keys.at(-1)!] = op.value;
    }
    return copy;
  };
  for (const [spec, code, path, fixable] of [
    [{ type: 'gantt', data: ganttData, options: { title: 'Garden shed project' }, annotations: badge }, 'invalid-options', '/annotations/0/label', true],
    [{ type: 'gantt', data: ganttData, annotations: [{ id: 'e1', kind: 'event', at: 'b1', label: 'Release', items: [{ label: 'Step' }] }] }, 'invalid-options', '/annotations/0/items', true],
    [{ type: 'column', data: catData, annotations: [{ kind: 'event', at: 'a', label: '1', labelPlacement: 'badge' }] }, 'invalid-options', '/annotations/0/labelPlacement', true],
    [{ type: 'line', data: catData, annotations: [{ kind: 'event', at: 'a', label: '1', labelPlacement: 'badge' }] }, 'invalid-options', '/annotations/0/labelPlacement', true],
    [{ type: 'column', data: catData, annotations: [{ id: 'dup', kind: 'valueLine', value: 10 }, { id: 'dup', kind: 'valueLine', value: 15 }] }, 'invalid-options', '/annotations/1/id', false],
    [{ type: 'grid', data: { panels: [{ id: 'p1', type: 'gantt', data: ganttData, annotations: badge }] } }, 'invalid-data', '/data/panels/0/annotations/0/label', true],
  ] as const) {
    const result = render({ spec }).body as { ok: boolean; errors: { code: string; path: string; fix?: JsonPatchOperation[] }[] };
    expect(result.ok, path).toBe(false);
    expect(result.errors[0]).toMatchObject({ code, path });
    if (fixable) {
      expect(result.errors[0]?.fix?.length, path).toBeGreaterThan(0);
      expect(render({ spec: patch(spec, result.errors[0]!.fix!), return: ['svg'] }).body.ok, path).toBe(true);
    }
  }
  expect(render({ spec: { type: 'diagram', data: diagram.data, options: diagram.options, annotations: [] }, return: ['svg'] }).body.ok).toBe(true);
});
