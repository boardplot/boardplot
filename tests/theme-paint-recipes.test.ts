import { describe, expect, it, vi } from 'vitest';
import '../src/core/charts';
import '../src/core/geo/packs';
import { layoutResolvedRequest, resolveChartRequest } from '../src/core/request';
import { repaintGeometry } from '../src/core/repaintGeometry';
import { resolvePaint } from '../src/core/svg/paint';
import { getFixtures } from '../src/fixtures';
import { listCharts } from '../src/core/registry';
import { colorRolePaints, groundTextPaint, paintColor, paintTokenColor, resolveTheme, themes } from '../src/core/theme';
import { compositeColor, contrastRatio } from '../src/core/color';
import { markVisibilityFloor, marksOnBands } from '../src/core/markVisibility';
import { refreshPaintWarnings } from '../src/core/paintWarningRules';
import { markLostOnBandWarnings } from '../src/core/paintWarnings';
import type { Paint, SceneNode } from '../src/core/types/scene';
import { prepareChart, serializePreparedChart } from '../src/react/prepare';
import { preparedResult, type PreparedChart } from '../src/react/prepared';
import { MARK_CONTRAST_FLOOR, palettePerceptualDistance, swatchApart } from '../src/core/colorDistance';

const dark = resolveTheme('standard-dark');

// This covers composite adapters as well as direct chart layouts. A cached
// light scene must retain enough information to reproduce a fresh dark scene.
describe('repaints all demo fixtures without changing layout or derived values', () => {
  const visibleScene = (scene: SceneNode[]) => scene.map(node => Object.fromEntries(
    Object.entries(node).filter(([key]) => !['separation', 'owner', 'display'].includes(key))
      .map(([key, value]) => [key, ['ink', 'fill', 'stroke'].includes(key) && value
        ? resolvePaint(value as Paint, dark) : value]),
  ));
  for (const definition of listCharts()) {
    it(definition.type, () => {
      for (const fixture of getFixtures(definition.type).filter(f => f.kind === 'example')) {
        const request = { type: definition.type, data: fixture.data, options: fixture.options, annotations: fixture.annotations };
        const source = layoutResolvedRequest(resolveChartRequest({ ...request, theme: 'standard' }));
        const target = layoutResolvedRequest(resolveChartRequest({ ...request, theme: 'standard-dark' }));
        expect(source.refused, fixture.id).toEqual(target.refused);
        if (source.refused || target.refused) continue;
        const repainted = repaintGeometry(source, dark, request.options as { palette?: string });
        expect(visibleScene(repainted.scene), fixture.id).toEqual(visibleScene(target.scene));
        expect(repainted.warnings, fixture.id).toEqual(target.warnings);
        expect(repainted.derived).toBe(source.derived);
        expect(repainted.labels).toBe(source.labels);
      }
    });
  }
});

// A light authored line over a shaded band refused the whole chart; it must draw darker, warn, and keep the warning true after a repaint.
it('draws a low-contrast authored line over a shaded band and warns', () => {
  const request = {
    type: 'line',
    data: {
      categories: ['Q1', 'Q2', 'Q3', 'Q4'].map(id => ({ id, label: id })),
      series: [{ id: 'brown', label: 'Brown', fill: '#D8C3A5', values: [4, 6, 5, 7] }],
    },
    options: { annotations: [{ kind: 'band' as const, from: 'Q2', to: 'Q3' }] },
  };
  const geometry = layoutResolvedRequest(resolveChartRequest({ ...request, theme: 'standard' }));
  const target = layoutResolvedRequest(resolveChartRequest({ ...request, theme: 'standard-dark' }));
  if (geometry.refused || target.refused) throw new Error('refused');
  expect(geometry.warnings.filter(w => w.code === 'line-band-authored-contrast')).toHaveLength(1);
  const light = resolveTheme('standard');
  const strokes = geometry.scene.flatMap(node => node.t === 'path' && node.owner?.seriesId === 'brown' && node.stroke ? [resolvePaint(node.stroke, light)] : [])
    .filter(css => css.toLowerCase() !== light.color.background.toLowerCase()); // the halo
  expect(strokes).toHaveLength(1);
  expect(Math.min(contrastRatio(strokes[0]!, light.color.background), contrastRatio(strokes[0]!, light.color.others))).toBeGreaterThanOrEqual(3.1);
  expect(repaintGeometry(geometry, dark, {}).warnings).toEqual(target.warnings);
  // Under highlightMode 'fade' the warning named the faded paint as the authored colour.
  const faded = layoutResolvedRequest(resolveChartRequest({ ...request, theme: 'standard', data: { ...request.data, series: [...request.data.series, { id: 'blue', label: 'Blue', values: [5, 7, 6, 8] }] },
    options: { ...request.options, highlight: ['blue'], highlightMode: 'fade' as const } }));
  if (faded.refused) throw new Error('refused');
  expect(faded.warnings.find(w => w.code === 'line-band-authored-contrast' && w.message.includes("'brown'"))?.message).toContain('colour #D8C3A5, faded to');
});

// a plain stack series next to an authored highlight took a near-identical blue and the two segments read as one.
it('a plain stack series skips a palette step that is not apart from an authored colour in its stack', () => {
  const geo = layoutResolvedRequest(resolveChartRequest({ type: 'column', theme: 'standard', data: { categories: [{ id: 'q1' }, { id: 'q2' }], series: [
    { id: 'a', label: 'Core', values: [40, 42] }, { id: 'b', label: 'New', colorRole: 'highlight', values: [10, 14] }, { id: 'c', label: 'Other', values: [20, 18] },
  ] }, options: { title: 'Core grows', variant: 'stacked100' } } as never));
  if (geo.refused) throw new Error('refused');
  const fill = (id: string) => resolvePaint((geo.scene.find(n => n.id === `mark:${id}:q1`) as { fill: Paint }).fill, resolveTheme('standard'));
  expect(fill('a')).not.toBe('#075A8E');
  expect(geo.warnings.map(w => w.code)).not.toContain('series-adjacent-similar');
});

// A third row group took the same grey as the rest rows, so the key showed two identical swatches.
it('keeps the row group colours of a bar table apart from its grey rest rows', () => {
  const rows = ['North', 'East', 'South', 'West', 'Lake', 'Hill'].map((label, i) => ({ id: label.toLowerCase(), label, group: ['low', 'mid', 'high'][i % 3] }));
  for (const theme of ['bridge', 'notation-dark']) {
    const geo = layoutResolvedRequest(resolveChartRequest({ type: 'bartable', theme, data: {
      categories: [...rows, { id: 'rest', label: 'Rest of world', residual: true }],
      series: [{ id: 'rev', label: 'Revenue' }],
      rowGroups: { title: 'Margin', groups: [{ id: 'low', label: 'Low' }, { id: 'mid', label: 'Middle' }, { id: 'high', label: 'High' }] },
      panels: [{ id: 'y1', label: '2025', unit: '$ billion', values: { rev: [9, 8, 7, 6, 5, 4, 3] } }],
    }, options: { title: 'Revenue by market', size: { width: 700 } } } as never));
    if (geo.refused) throw new Error('refused');
    expect(geo.warnings.map(w => w.code)).not.toContain('series-indistinguishable');
  }
});

// A host theme with mid-grey neutrals drew three receding series beside a highlight in one grey.
it('keeps the neutral ramp steps apart when the light neutral sits on the neutral mark', () => {
  const series = ['a', 'b', 'c', 'd'].map((id, i) => ({ id, label: `Part ${id}`, values: [6 - i, 4 - i / 2], ...(i === 0 ? { colorRole: 'highlight' } : {}) }));
  const theme = { preset: 'bridge', overrides: { color: { neutralLight: '#929396', neutral: '#949698', neutralMark: '#949698' } } };
  const geo = layoutResolvedRequest(resolveChartRequest({ type: 'column', data: { categories: [{ id: 'q1' }, { id: 'q2' }], series },
    options: { title: 'Share', variant: 'stacked100', theme } } as never));
  if (geo.refused) throw new Error('refused');
  const active = resolveTheme(theme as never);
  const fill = (id: string) => resolvePaint((geo.scene.find(n => n.id === `mark:${id}:q1`) as { fill: Paint }).fill, active);
  expect(palettePerceptualDistance(fill('b'), fill('c'), 'normal')).toBeGreaterThanOrEqual(6);
  expect(palettePerceptualDistance(fill('c'), fill('d'), 'normal')).toBeGreaterThanOrEqual(6);
  expect(geo.warnings.map(w => w.code)).not.toContain('series-adjacent-similar');
});

// A five-part 100% stack in the default theme warned that the theme's own stack ramp was too close.
it('holds a theme stack ramp to the ordered step, not the categorical floors', () => {
  const series = ['a', 'b', 'c', 'd', 'e'].map((id, i) => ({ id, label: id, values: [30 - 5 * i, 32 - 5 * i] }));
  const geo = layoutResolvedRequest(resolveChartRequest({ type: 'column', theme: 'boardroom', data: { categories: [{ id: 'q1' }, { id: 'q2' }], series },
    options: { title: 'Share', variant: 'stacked100' } } as never));
  if (geo.refused) throw new Error('refused');
  expect(geo.warnings.map(w => w.code)).not.toContain('series-adjacent-similar');
});

// an Others segment inside a band drew in the band's own fill and vanished without a word.
// The presets give Others its own step now, so the case is an author-set Others equal to the band.
it('warns when a mark has the fill of the band behind it, and keeps the fill', () => {
  const geo = layoutResolvedRequest(resolveChartRequest({ type: 'column', theme: { preset: 'standard', overrides: { color: { othersMark: '#EDF0F3' } } }, data: { categories: [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }], series: [
    { id: 'a', label: 'Core', values: [40, 42, 45] }, { id: 'o', label: 'Other', colorRole: 'others', values: [20, 18, 16] },
  ] }, options: { title: 'Core grows', variant: 'stacked' }, annotations: [{ kind: 'band', from: 'm2', to: 'm3', label: 'Campaign' }] } as never));
  if (geo.refused) throw new Error('refused');
  expect(geo.warnings.filter(w => w.code === 'mark-lost-on-band').map(w => w.owner?.seriesId)).toEqual(['o']);
});

// Visible stripes and outlines must prevent false band warnings, while invisible patterns must still warn after a theme change.
it('judges the visible stripes and outlines of marks on a band', () => {
  const theme = resolveTheme('standard');
  type Rect = Extract<SceneNode, { t: 'rect' }>;
  const band: Rect = { t: 'rect', id: 'band', part: 'band', owner: { annotationId: 'band' }, rect: { x: 0, y: 0, w: 100, h: 100 }, fill: { token: 'background' } };
  const mark: Rect = { t: 'rect', id: 'mark:s:a', part: 'bar', owner: { seriesId: 's', categoryId: 'a' }, rect: { x: 10, y: 10, w: 20, h: 30 },
    fill: { token: 'background' }, separation: { fill: { token: 'background' }, backing: { token: 'background' } } };
  const cases: [Partial<Rect>, boolean][] = [
    [{ pattern: 'hatch45', hatchGround: band.fill, hatchEdge: false }, false],
    [{ pattern: 'hatch45', fill: { css: theme.color.background }, hatchGround: band.fill, hatchEdge: false }, true],
    [{ pattern: 'crosshatch', fill: { css: theme.color.background }, hatchGround: band.fill, hatchEdge: false }, true],
    [{ stroke: { token: 'ink' }, strokeWidth: 1 }, false],
    [{ stroke: { token: 'ink' }, strokeWidth: 0 }, true],
    [{ pattern: 'hollow', fill: { token: 'ink' } }, false],
    [{ pattern: 'hollow' }, true],
  ];
  for (const [paints, lost] of cases) {
    const pairs = marksOnBands([band, { ...mark, ...paints }]);
    expect(markLostOnBandWarnings(theme, pairs), JSON.stringify(paints)).toHaveLength(lost ? 1 : 0);
  }
  // Identical base fills with different patterns must not collapse to the first mark's warning decision.
  const mixed = marksOnBands([band, { ...mark, pattern: 'hatch45', hatchGround: band.fill, hatchEdge: false }, { ...mark, id: 'mark:s:b' }]);
  expect(markLostOnBandWarnings(theme, mixed)).toHaveLength(1);
  const pairs = marksOnBands([band, { ...mark, ...cases[1]![0] }]);
  const rules = [{ kind: 'mark-lost-on-band' as const, pairs, before: 0 }];
  const inkHatch = { ...theme, pattern: { ...theme.pattern, hatchColor: 'ink' as const } };
  expect(refreshPaintWarnings(markLostOnBandWarnings(theme, pairs), rules, inkHatch)).toEqual([]);
});

// Alpha series fills must choose label ink against the visible colour, including on a paint-only repaint.
it('reads inside labels on translucent series fills', () => {
  const request = { type: 'column', data: { categories: [{ id: 'a' }], series: [{ id: 's', fill: 'rgba(0,0,0,0.04)', values: [100] }] }, options: { size: { width: 480, height: 300 }, labelPlacements: { 'point:s:a': 'insideEnd' }, legend: 'none' } };
  const source = layoutResolvedRequest(resolveChartRequest({ ...request, theme: 'standard' } as never));
  if (source.refused) throw new Error('refused');
  for (const preset of ['standard', 'standard-dark']) {
    const theme = resolveTheme(preset);
    const geometry = repaintGeometry(source, theme, {});
    const text = geometry.scene.find(n => n.t === 'text' && n.owner?.seriesId === 's' && n.id === 'label:point:s:a') as Extract<SceneNode, { t: 'text' }> | undefined;
    expect(text).toBeDefined();
    const ground = compositeColor('rgba(0,0,0,0.04)', theme.color.background);
    expect(contrastRatio(resolvePaint(text!.ink, theme), ground)).toBeGreaterThanOrEqual(4.5);
  }
});

// Scene paints are caller data: a recipe edited in place must not keep the ink cached for its old ground.
it('re-picks a ground-text ink after its recipe is edited in place', () => {
  const theme = resolveTheme('standard');
  const ground: { css: string } = { css: '#eeeeee' };
  const ink = groundTextPaint({ token: 'ink' }, ground);
  expect(contrastRatio(paintColor(theme, ink), '#eeeeee')).toBeGreaterThanOrEqual(4.5);
  ground.css = '#000000';
  expect(paintColor(theme, ink)).toBe(paintColor(theme, structuredClone(ink)));
  expect(contrastRatio(paintColor(theme, ink), '#000000')).toBeGreaterThanOrEqual(4.5);
});

// The bullet bar was a mid grey with a white box round it on dark bands: it paints in the mark ink, keeps an
// outline only where it misses 3:1 on a band it lies on, draws the target in the data stroke, and bolds names and values.
it('paints the bullet bar in the mark ink and outlines it only below 3:1 on the bands under it', () => {
  const five = [{ to: 10 }, { to: 20 }, { to: 30 }, { to: 40 }, { to: 50 }];
  const request = {
    type: 'bullet',
    data: { rows: [
      { id: 'four', label: 'Four bands', value: 32, target: 35, bands: [{ to: 10, label: 'Poor' }, { to: 20, label: 'Fair' }, { to: 30, label: 'Good' }, { to: 40, label: 'Leading' }] },
      { id: 'five', label: 'Five bands', value: 32, target: 35, bands: five },
      { id: 'light', label: 'Light end only', value: 8, target: 9, bands: five, direction: 'lowerIsBetter' as const },
    ] },
    options: { sharedScale: true, footnotes: ['Bands run from dark (poor) to light (good).'] },
  };
  const geometry = layoutResolvedRequest(resolveChartRequest({ ...request, theme: 'boardroom' }));
  if (geometry.refused) throw new Error('refused');
  const theme = resolveTheme('boardroom');
  const node = (id: string) => geometry.scene.find(n => n.id === id)!;
  const bar = (id: string) => node(`bar:${id}`) as Extract<SceneNode, { t: 'rect' }>;
  expect(resolvePaint(bar('four').fill, theme)).toBe(paintColor(theme, { token: 'markInk' }));
  expect(bar('four').stroke).toBeUndefined();
  expect(bar('five').stroke).toBeUndefined();
  expect(bar('light').stroke).toBeUndefined();
  // The full band fill steps the five bands 0.12 apart: the darkest misses 3:1 under the bar.
  const full = layoutResolvedRequest(resolveChartRequest({ ...request, theme: { preset: 'boardroom', overrides: { marks: { bulletBandFill: 'full' } } } }));
  if (full.refused) throw new Error('refused');
  expect((full.scene.find(n => n.id === 'bar:five') as Extract<SceneNode, { t: 'rect' }>).stroke).toBeDefined();
  expect((node('target:four') as Extract<SceneNode, { t: 'line' }>).width).toBe(2);
  const weight = (id: string) => (node(id) as Extract<SceneNode, { t: 'text' }>).font.weight;
  expect(weight('label:category:four')).toBe(600);
  expect(weight('label:point:four')).toBe(700);
});

// The site's hero chart drew a light box round every pale segment on a dark page only, which read as a selection.
it('draws no outline round a pale segment on a dark page unless marks.contrastEdge is true', () => {
  const fixture = getFixtures('column').find(f => f.id === 'integrated-stacked-variance')!;
  const outlined = (contrastEdge?: boolean) => {
    const theme = contrastEdge ? { preset: 'standard-dark', overrides: { marks: { contrastEdge } } } : 'standard-dark';
    const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'column', data: fixture.data, options: fixture.options, annotations: fixture.annotations, theme }));
    if (geometry.refused) throw new Error('refused');
    return geometry.scene.filter(node => node.t === 'rect' && node.part === 'segment' && (node.strokeWidth ?? 0) > 0).length;
  };
  expect(outlined()).toBe(0);
  expect(outlined(true)).toBeGreaterThan(0);
});

// The grid's own swatch pass re-judged a themed child panel's key swatches in the grid's theme and dropped their hairlines.
it('keeps a themed grid panel swatch hairline decided in the panel theme', () => {
  const funnel = getFixtures('funnel').find(f => f.id === 'lead-funnel')!;
  const theme = { preset: 'standard-dark', overrides: { marks: { contrastEdge: true } } };
  const data = { ...funnel.data, series: (funnel.data as { series: object[] }).series.map(series => ({ ...series, fill: '#203040' })) };
  const panel = { id: 'p', type: 'funnel', data, options: { ...funnel.options, theme } };
  const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'grid', data: { panels: [panel] }, options: {}, theme: 'standard' }));
  if (geometry.refused) throw new Error('refused');
  const swatches = geometry.scene.filter(node => node.t === 'rect' && node.part === 'labelSwatch');
  expect(swatches.some(node => node.t === 'rect' && (node.strokeWidth ?? 0) > 0)).toBe(true);
});

// A faded Others area lost its dark-page outline and drew at 1.24:1 on the page.
it('keeps a faded Others area at the page floor on a dark page', () => {
  const request = {
    type: 'line',
    data: {
      categories: ['Q1', 'Q2', 'Q3'].map(id => ({ id, label: id })),
      series: [{ id: 'a', label: 'Alpha', values: [60, 50, 60] }, { id: 'o', label: 'Other', colorRole: 'others', values: [40, 50, 40] }],
    },
    options: { variant: 'stacked100-area', highlight: ['a'], highlightMode: 'fade' },
  };
  const geometry = layoutResolvedRequest(resolveChartRequest({ ...request, theme: 'standard-dark' }));
  if (geometry.refused) throw new Error('refused');
  const fills = geometry.scene.filter(node => node.t === 'path' && node.owner?.seriesId === 'o' && node.fill)
    .map(node => paintColor(dark, (node as { fill: Paint }).fill));
  expect(fills.length).toBeGreaterThan(0);
  for (const css of fills) expect(contrastRatio(css, dark.color.background)).toBeGreaterThanOrEqual(1.4);
});

// Two highlighted layers gave a faded layer beside them the colour that sets highlights apart, not its own.
it('keeps the own colour of a faded layer when two layers are highlighted', () => {
  const fill = (highlight: string[]) => {
    const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'line', theme: 'standard',
      data: { categories: ['Q1', 'Q2', 'Q3'], series: ['a', 'b', 'c', 'd'].map((id, i) => ({ id, label: id, values: [20 + i, 22 + i, 24 + i] })) },
      options: { variant: 'stacked-area', highlight, highlightMode: 'fade' } } as never));
    if (geometry.refused) throw new Error('refused');
    return geometry.scene.filter(node => node.t === 'path' && node.owner?.seriesId === 'd' && node.fill).map(node => paintColor(resolveTheme('standard'), (node as { fill: Paint }).fill));
  };
  expect(fill(['a']).length).toBeGreaterThan(0);
  expect(fill(['a', 'b'])).toEqual(fill(['a']));
});

// With no outline round a fill, a pale fill is the page: each recipe holds its own light-page floor too.
const light = resolveTheme('standard');

it('keeps the palest pie slice at the page floor on a light page', () => {
  const fixture = getFixtures('pie').find(f => f.id === 'ten-tiny-slices')!;
  const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'pie', data: fixture.data, options: fixture.options, theme: 'standard' }));
  if (geometry.refused) throw new Error('refused');
  const slices = geometry.scene.filter(node => node.t === 'path' && node.part === 'slice' && node.fill && !node.pattern);
  expect(slices.length).toBeGreaterThan(0);
  for (const node of slices) expect(contrastRatio(paintColor(light, (node as { fill: Paint }).fill), light.color.background)).toBeGreaterThanOrEqual(1.4);
});

it('keeps a faded Others area at the page floor on a light page', () => {
  const request = {
    type: 'line',
    data: {
      categories: ['Q1', 'Q2', 'Q3'].map(id => ({ id, label: id })),
      series: [{ id: 'a', label: 'Alpha', values: [60, 50, 60] }, { id: 'o', label: 'Other', colorRole: 'others', values: [40, 50, 40] }],
    },
    options: { variant: 'stacked100-area', highlight: ['a'], highlightMode: 'fade' },
  };
  const geometry = layoutResolvedRequest(resolveChartRequest({ ...request, theme: 'standard' }));
  if (geometry.refused) throw new Error('refused');
  const fills = geometry.scene.filter(node => node.t === 'path' && node.owner?.seriesId === 'o' && node.fill)
    .map(node => paintColor(light, (node as { fill: Paint }).fill));
  expect(fills.length).toBeGreaterThan(0);
  for (const css of fills) expect(contrastRatio(css, light.color.background)).toBeGreaterThanOrEqual(1.4);
});

it('gives the Others mark and the rest mark a colour that reads against a light page without an outline', () => {
  expect(contrastRatio(paintTokenColor(light, 'othersMark'), light.color.background)).toBeGreaterThanOrEqual(1.4);
  expect(contrastRatio(paintTokenColor(light, 'rest'), light.color.background)).toBeGreaterThanOrEqual(1.4);
});

// A highlighted funnel row stands on a tint; its pale "open" segment and key swatch were lost in it.
it('keeps a hairline on a funnel segment and key swatch that read under 1.4:1 on the highlighted row', () => {
  const fixture = getFixtures('funnel').find(f => f.id === 'lead-funnel')!;
  const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'funnel', data: fixture.data, options: fixture.options, theme: 'notation-dark' }));
  if (geometry.refused) throw new Error('refused');
  const width = (id: string) => (geometry.scene.find(node => node.id === id) as { strokeWidth?: number } | undefined)?.strokeWidth;
  expect(width('mark:offer:open')).toBeGreaterThan(0);
  expect(width('swatch:segment:offer:open')).toBeGreaterThan(0);
});

// The second measure of a stacked metric panel washed toward the page and drew at 1.31:1 on notation-dark, with no outline.
it('keeps a stacked metric panel measure at the page floor on notation-dark', () => {
  const fixture = getFixtures('grid').find(f => f.id === 'metric-stack-volume')!;
  const theme = resolveTheme('notation-dark');
  const geometry = layoutResolvedRequest(resolveChartRequest({ type: 'grid', data: fixture.data, options: fixture.options, theme: 'notation-dark' }));
  if (geometry.refused) throw new Error('refused');
  const bars = geometry.scene.filter(node => node.t === 'rect' && node.part === 'segment' && String(node.id).startsWith('completed:bar:') && node.fill && !node.pattern);
  expect(bars.length).toBeGreaterThan(0);
  for (const node of bars) expect(contrastRatio(paintColor(theme, (node as { fill: Paint }).fill), theme.color.background)).toBeGreaterThanOrEqual(1.4);
});

// A highlighted grouped bar stands on a row tint; its Others bar read 1.25:1 against it with no outline.
it('keeps a hairline on an Others bar that reads under 1.4:1 on its highlighted row', () => {
  const request = {
    type: 'bar',
    data: {
      categories: ['a', 'b'].map(id => ({ id, label: id })),
      series: [{ id: 'main', label: 'Main', values: [40, 30] }, { id: 'other', label: 'Other', colorRole: 'others', values: [20, 10] }],
    },
    options: { variant: 'grouped', highlight: ['a'] },
    theme: 'standard',
  };
  const geometry = layoutResolvedRequest(resolveChartRequest(request as never));
  if (geometry.refused) throw new Error('refused');
  const bar = geometry.scene.find(node => node.t === 'rect' && node.owner?.seriesId === 'other' && node.owner?.categoryId === 'a') as { strokeWidth?: number } | undefined;
  expect(bar?.strokeWidth).toBeGreaterThan(0);
});

it('keeps the outline of a Plan stack on a highlighted category', () => {
  // The ground hairline slot once replaced any ink stroke, so highlighting a Plan category dropped its outline (width 1.5 to 0).
  const request = {
    type: 'column',
    data: {
      categories: ['a', 'b'].map(id => ({ id, label: id })),
      series: [{ id: 's1', label: 'One', values: [{ number: 5, scenario: 'PL' }, { number: 6 }] }, { id: 's2', label: 'Two', values: [{ number: 3, scenario: 'PL' }, { number: 4 }] }],
    },
    options: { variant: 'stacked', highlight: 'a' },
    theme: 'standard',
  };
  const geometry = layoutResolvedRequest(resolveChartRequest(request as never));
  if (geometry.refused) throw new Error('refused');
  const plan = geometry.scene.find(node => node.t === 'rect' && node.owner?.seriesId === 's1' && node.owner?.categoryId === 'a') as { strokeWidth?: number } | undefined;
  expect(plan?.strokeWidth).toBe(resolveChartRequest(request as never).theme.pattern.outlineStrokeWidth);
});

// Two series with one colour role drew in one grey, so the reader could tell them apart only by their order.
it('draws series that share a colour role in distinct steps of that colour', () => {
  for (const type of ['bar', 'column'] as const) {
    for (const theme of ['standard', 'standard-dark']) {
      const geo = layoutResolvedRequest(resolveChartRequest({ type, theme, data: { categories: [{ id: 'n' }, { id: 's' }], series: [
        { id: 'plan', label: 'Plan', colorRole: 'neutral', values: [40, 30] },
        { id: 'py', label: 'Prior year', colorRole: 'neutral', values: [35, 32] },
        { id: 'ac', label: 'Actual', values: [42, 28] },
      ] }, options: { title: 'Actual beats plan', variant: 'grouped' } } as never));
      if (geo.refused) throw new Error('refused');
      const fill = (id: string) => resolvePaint((geo.scene.find(n => n.id === (type === 'bar' ? `mark:n:${id}` : `mark:${id}:n`)) as { fill: Paint }).fill, resolveTheme(theme));
      expect(fill('plan'), `${type} ${theme}`).not.toBe(fill('py'));
      expect(geo.warnings.map(w => w.code), `${type} ${theme}`).not.toContain('series-indistinguishable');
    }
    // A plain series must skip the step colour a role series draws, not the role's full colour.
    const stepped = layoutResolvedRequest(resolveChartRequest({ type, theme: { preset: 'standard', overrides: { color: { series: ['#075A8E', '#55BEF7', '#99a0a8', '#838CDA'] } } },
      data: { categories: [{ id: 'n' }, { id: 's' }], series: [
        { id: 'plan', label: 'Plan', colorRole: 'neutral', values: [40, 30] },
        { id: 'py', label: 'Prior year', colorRole: 'neutral', values: [35, 32] },
        { id: 'ac', label: 'Actual', values: [42, 28] },
      ] }, options: { title: 'Actual beats plan', variant: 'grouped' } } as never));
    if (stepped.refused) throw new Error('refused');
    expect(stepped.warnings.map(w => w.code), `${type} custom series`).not.toContain('series-indistinguishable');
  }
});

// Only column, bar and dot stepped a shared colour role; every other type drew such series in one colour, so the reader could not tell them apart.
describe('draws series that share a colour role in distinct steps in every type', () => {
  const cats = ['a', 'b', 'c'].map(id => ({ id, label: id.toUpperCase() }));
  const S = ['s1', 's2', 's3'];
  const series = (values = (i: number) => [20 + i * 5, 25 + i * 4, 22 + i * 3]) => S.map((id, i) => ({ id, label: `Series ${i + 1}`, colorRole: 'good', values: values(i) }));
  const G = ['g1', 'g2', 'g3'];
  const groups = G.map((id, i) => ({ id, label: `Group ${i + 1}`, colorRole: 'good' }));
  // `filled`: in a role whose marks mix fills and lines, the filled marks; they draw the steps nearest the role's colour.
  const cases: [string, Record<string, unknown>, string[], keyed: boolean, filled?: string[]][] = [
    ['column stacked', { type: 'column', data: { categories: cats, series: series() }, options: { variant: 'stacked' } }, S, true],
    ['bar grouped', { type: 'bar', data: { categories: cats, series: series() }, options: { variant: 'grouped' } }, S, true],
    ['dot', { type: 'dot', data: { categories: cats, series: series() } }, S, true],
    ['line', { type: 'line', data: { categories: cats, series: series() } }, S, false],
    ['line stacked-area', { type: 'line', data: { categories: cats, series: series() }, options: { variant: 'stacked-area' } }, S, false],
    ['combo', { type: 'combo', data: { categories: cats, series: series().map((s, i) => i === 0 ? s : { ...s, kind: 'line' }) } }, S, true, ['s1']],
    // The lead area of a line chart took the darkest step of the line ladder, a near-black area for a role named good.
    ['line area lead', { type: 'line', data: { categories: cats, series: series() }, options: { variant: 'area' } }, S, false, ['s1']],
    ['funnel', { type: 'funnel', data: { categories: cats, series: series((i) => [100 - i * 10, 60 - i * 5, 30 - i * 3]) }, options: { variant: 'rows' } }, S, true],
    ['funnel centered', { type: 'funnel', data: { categories: cats, series: series((i) => [100 - i * 10, 60 - i * 5, 30 - i * 3]) }, options: { variant: 'centered' } }, S, true],
    ['mekko', { type: 'mekko', data: { categories: cats, series: series() }, options: { variant: 'stacked100' } }, S, false],
    ['slope with a key', { type: 'slope', data: { categories: cats.slice(0, 2), series: series((i) => [10 + i * 6, 14 + i * 3]) }, options: { legend: 'top' } }, S, true],
    ['butterfly', { type: 'butterfly', data: { categories: cats, series: series().slice(0, 2) }, options: { a: 's1', b: 's2' } }, S.slice(0, 2), false],
    ['bartable', { type: 'bartable', data: { categories: cats, series: S.map((id, i) => ({ id, label: `Series ${i + 1}`, colorRole: 'good' })), panels: [{ id: 'p', label: 'P', unit: '$m', values: { s1: [20, 25, 22], s2: [25, 29, 25], s3: [30, 33, 28] } }] } }, S, true],
    ['waffle', { type: 'waffle', data: { categories: [{ id: 'o', label: 'Orders' }], series: series((i) => [[30, 25, 15][i]!]) }, options: { variant: 'cells' } }, S, false],
    ['scatter', { type: 'scatter', data: { groups, points: G.flatMap((g, gi) => [0, 1, 2].map(k => ({ id: `${g}${k}`, group: g, label: `${g}${k}`, x: gi * 3 + k, y: gi + k * 2 }))) } }, G, true],
    // A small dot took the stroke ladder and a large marker the fill ladder, so a circle of one group and a triangle of another drew one colour.
    ['scatter mixed markers', { type: 'scatter', width: 720, data: { groups: groups.map((g, gi) => gi === 2 ? { ...g, marker: 'triangle' } : g), points: G.flatMap((g, gi) => [0, 1].map(k => ({ id: `${g}${k}`, group: g, label: `${g}${k}`, x: gi * 3 + k, y: gi + k * 2 }))) } }, G, true, ['g3']],
    ['treemap', { type: 'treemap', data: { groups, items: G.flatMap((g, gi) => [0, 1].map(k => ({ id: `${g}${k}`, label: `${g}${k}`, group: g, value: 100 - gi * 20 - k * 10 }))) } }, G, true],
    ['waterfall', { type: 'waterfall', data: { items: [{ id: 'st', label: 'Start', type: 'total', value: 100 }, { id: 'v', label: 'Volume', segments: S.map((id, i) => ({ id, label: `Segment ${i + 1}`, colorRole: 'good', value: 10 + i * 4 })) }, { id: 'en', label: 'End', type: 'total' }] } }, S, true],
  ];
  it.each(cases)('%s', (_, request, ids, keyed, filled) => {
    const light = layoutResolvedRequest(resolveChartRequest({ ...request, theme: 'standard', options: { title: 'Three series, one role', ...(request.options as object) } } as never));
    if (light.refused) throw new Error('refused');
    for (const theme of ['standard', 'standard-dark']) {
      const fresh = layoutResolvedRequest(resolveChartRequest({ ...request, theme, options: { title: 'Three series, one role', ...(request.options as object) } } as never));
      if (fresh.refused) throw new Error('refused');
      // A repaint from light to dark gives the steps a dark layout would.
      for (const geo of theme === 'standard' ? [fresh] : [fresh, repaintGeometry(light, resolveTheme(theme), {})]) {
        const marks = new Map<string, string>();
        const keys = new Map<string, string>();
        for (const node of geo.scene) {
          const id = node.owner?.segmentId ?? node.owner?.seriesId ?? node.owner?.pointId?.slice(0, 2);
          const paint = 'fill' in node && node.fill ? node.fill : 'stroke' in node ? node.stroke : undefined;
          if (!id || !ids.includes(id) || !paint || node.t === 'text' || /casing|leader|label|halo|connector|baseline|gridline|hit|track|rule/i.test(node.part ?? '')) continue;
          const css = resolvePaint(paint, resolveTheme(theme));
          if (css.toLowerCase() === resolveTheme(theme).color.background.toLowerCase()) continue;
          const target = /swatch|legendKey/.test(node.part ?? '') ? keys : marks;
          if (!target.has(id)) target.set(id, css);
        }
        expect(new Set(ids.map(id => marks.get(id))).size, `${theme} marks`).toBe(ids.length);
        // A key, where one is drawn, shows each series in its mark's colour.
        if (keyed) expect(keys.size, `${theme} key`).toBe(ids.length);
        for (const [id, key] of keys) expect(key, `${theme} key ${id}`).toBe(marks.get(id));
        expect(geo.warnings.map(w => w.code), theme).not.toContain('series-indistinguishable');
        // The steps stood 10.8 OKLab apart, under the swatch floor of 12, so a stack warned series-adjacent-similar on the default colours.
        expect(geo.warnings.map(w => w.code), theme).not.toContain('series-adjacent-similar');
        const page = resolveTheme(theme).color.background;
        for (const [i, a] of [...marks.values()].entries()) {
          expect(contrastRatio(a, page), `${theme} ${a} on the page`).toBeGreaterThanOrEqual(markVisibilityFloor(page));
          for (const b of [...marks.values()].slice(i + 1)) expect(swatchApart(a, b), `${theme} ${a} / ${b}`).toBe(true);
        }
        const base = resolvePaint({ token: 'good' }, resolveTheme(theme));
        const near = (id: string) => palettePerceptualDistance(marks.get(id)!, base, 'normal');
        for (const f of filled ?? []) for (const l of ids.filter(id => !filled!.includes(id))) expect(near(f), `${theme} ${f} nearer the role's colour than ${l}`).toBeLessThan(near(l));
      }
    }
  });
});

// Steps of a shared colour role sat under the swatch floor and their palest step sank into the page as a thin line or dot, in every preset.
it.each(Object.keys(themes))('keeps two or three series of one colour role apart and visible on %s', (preset) => {
  const theme = resolveTheme(preset);
  const page = theme.color.background;
  for (const role of ['good', 'bad', 'warn', 'neutral', 'highlight', 'total', 'series-1']) for (const fill of [true, false]) for (const count of [2, 3]) {
    const series = Array.from({ length: count }, (_, i) => ({ id: `s${i}`, colorRole: role }));
    const paints = colorRolePaints(series, fill);
    const colors = series.map(s => paintColor(theme, paints.get(s.id)!));
    const floor = fill ? markVisibilityFloor(page) : MARK_CONTRAST_FLOOR;
    for (const [i, a] of colors.entries()) {
      expect(contrastRatio(a, page), `${role} ${fill ? 'fill' : 'stroke'} ${count}: ${a} on the page`).toBeGreaterThanOrEqual(floor);
      for (const b of colors.slice(i + 1)) expect(swatchApart(a, b), `${role} ${fill ? 'fill' : 'stroke'} ${count}: ${a} / ${b}`).toBe(true);
    }
  }
});

// Scenario series took their rank colour, so a prior year listed first painted darker than the actual and the look changed with series order.
it.each(['column', 'bar'] as const)('paints scenario %s series from the actual, whatever the series order', (type) => {
  const series = {
    ac: { id: 'ac', label: 'Actual', scenario: 'AC' as const, values: [101, 108, null] },
    py: { id: 'py', label: 'Prior year', scenario: 'PY' as const, values: [90, 101, null] },
    pl: { id: 'pl', label: 'Plan', scenario: 'PL' as const, values: [104, 112, 120] },
    fc: { id: 'fc', label: 'Forecast', scenario: 'FC' as const, values: [null, null, 117] },
  };
  for (const theme of ['boardroom', 'standard', 'standard-dark', 'notation', 'notation-dark', 'capital', 'studio', 'glass']) {
    const resolved = resolveTheme(theme);
    const paints = (order: (keyof typeof series)[]) => {
      const geometry = layoutResolvedRequest(resolveChartRequest({
        type,
        theme,
        data: { categories: ['y1', 'y2', 'y3'].map(id => ({ id, label: id })), series: order.map(key => series[key]) },
        options: { variant: 'grouped' },
      }));
      if (geometry.refused) throw new Error('refused');
      // The cell's base colour, before its pattern: PL outlines it and FC hatches it.
      const paint = (id: string) => {
        const node = geometry.scene.find((n): n is Extract<SceneNode, { t: 'rect' }> => n.t === 'rect' && n.owner?.seriesId === id && !!n.owner.categoryId && !!n.fill);
        return node?.fill ? resolvePaint(node.fill, resolved) : undefined;
      };
      return { ac: paint('ac'), py: paint('py'), pl: paint('pl'), fc: paint('fc') };
    };
    const acFirst = paints(['ac', 'py', 'pl', 'fc']);
    expect(paints(['py', 'ac', 'pl', 'fc']), theme).toEqual(acFirst);
    // FC may lift off a dark page's floor, so only PL is held to the actual's exact colour.
    expect(acFirst.pl, theme).toBe(acFirst.ac);
    expect(acFirst.py, theme).not.toBe(acFirst.ac);
  }
});

// Pairing a scenario with its actual must never give two unpatterned columns one colour: an authored PY fill and a stacked PY segment stay apart.
it('keeps scenario columns apart from an authored fill and in a stack', () => {
  const resolved = resolveTheme('standard');
  const fills = (variant: 'grouped' | 'stacked', series: { id: string; label: string; scenario?: 'AC' | 'PY'; fill?: string; values: number[] }[]) => {
    const geometry = layoutResolvedRequest(resolveChartRequest({
      type: 'column', theme: 'standard',
      data: { categories: ['y1', 'y2'].map(id => ({ id, label: id })), series },
      options: { variant },
    }));
    if (geometry.refused) throw new Error('refused');
    return series.map(s => {
      const node = geometry.scene.find((n): n is Extract<SceneNode, { t: 'rect' }> => n.t === 'rect' && n.owner?.seriesId === s.id && !!n.owner.categoryId && !!n.fill);
      return node?.fill ? resolvePaint(node.fill, resolved) : undefined;
    });
  };
  const [ac, py] = fills('grouped', [{ id: 'ac', label: 'Actual', values: [3, 4] }, { id: 'py', label: 'Prior year', scenario: 'PY', fill: '#075A8E', values: [2, 3] }]);
  expect(ac).not.toBe(py);
  const stack = fills('stacked', [{ id: 'a', label: 'North', values: [3, 4] }, { id: 'b', label: 'South', values: [2, 2] }, { id: 'py', label: 'Prior year', scenario: 'PY', values: [1, 2] }]);
  expect(new Set(stack).size).toBe(3);
});

// Sorting bar segments reordered the series before pairing, so a plan took the colour of another actual.
it('pairs sorted bar scenarios with their own actual', () => {
  const resolved = resolveTheme('standard');
  const geometry = layoutResolvedRequest(resolveChartRequest({
    type: 'bar', theme: 'standard',
    data: {
      categories: ['y1'].map(id => ({ id, label: id })),
      series: [
        { id: 'a', label: 'North', values: [100] },
        { id: 'b', label: 'South', values: [20] },
        { id: 'pa', label: 'North plan', scenario: 'PL', values: [10] },
        { id: 'pb', label: 'South plan', scenario: 'PL', values: [80] },
      ],
    },
    options: { variant: 'grouped', sort: { segments: 'asc' } },
  }));
  if (geometry.refused) throw new Error('refused');
  const paint = (id: string) => {
    const node = geometry.scene.find((n): n is Extract<SceneNode, { t: 'rect' }> => n.t === 'rect' && n.owner?.seriesId === id && !!n.owner.categoryId && !!n.fill);
    return node?.fill ? resolvePaint(node.fill, resolved) : undefined;
  };
  expect(paint('pa')).toBe(paint('a'));
  expect(paint('pb')).toBe(paint('b'));
  expect(paint('a')).not.toBe(paint('b'));
});

// A value matrix printed its dark values in the theme ink on light fills and in near-black on mid fills, so 0.61 stood bold beside 0.55. Its dark values now share one ink, in each theme.
it('prints the dark values of one heatmap matrix in one ink', () => {
  const request = {
    type: 'heatmap',
    data: {
      categories: Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, label: `C${i}` })),
      series: Array.from({ length: 6 }, (_, s) => ({ id: `s${s}`, label: `S${s}`, values: Array.from({ length: 12 }, (_, i) => 0.25 + ((s * 7 + i * 5) % 13) * 0.05) })),
    },
    options: { variant: 'value', scale: 'continuous' },
  };
  for (const themeName of ['standard', 'standard-dark']) {
    const scene = layoutResolvedRequest(resolveChartRequest({ ...request, theme: themeName }));
    if (scene.refused) throw new Error('refused');
    const theme = resolveTheme(themeName);
    const inks = scene.labels.filter(label => label.id.startsWith('point:')).map(label => resolvePaint(label.ink, theme).toLowerCase());
    const darkInks = inks.filter(css => contrastRatio(css, '#000000') < contrastRatio(css, '#ffffff'));
    expect(inks.length, themeName).toBe(72);
    expect(new Set(darkInks).size, themeName).toBe(1);
  }
});

// The matrix list sat in the recipe of every label, so JSON copied it 576 times for a 24 x 24 heatmap (13 MB where 1 MB suffices). The prepared chart lists it once and the labels share it again.
it('lists a heatmap matrix once in the prepared chart', async () => {
  const spec = {
    type: 'heatmap' as const,
    data: {
      categories: Array.from({ length: 24 }, (_, i) => ({ id: `c${i}`, label: `C${i}` })),
      series: Array.from({ length: 24 }, (_, s) => ({ id: `s${s}`, label: `S${s}`, values: Array.from({ length: 24 }, (_, i) => 0.2 + (((s * 7 + i * 5) * 37) % 576) / 576 * 0.7) })),
    },
    options: { variant: 'value' as const, scale: 'continuous' as const },
  };
  const prepared = await prepareChart({ ...spec, size: { width: 1200, height: 800 } } as Parameters<typeof prepareChart>[0]) as PreparedChart;
  expect(serializePreparedChart(prepared).length).toBeLessThan(2_000_000);
  const result = preparedResult(prepared);
  if (result.refused) throw new Error('refused');
  const lists = new Set(result.scene.flatMap(node => node.t === 'text' && 'token' in node.ink && node.ink.theme?.kind === 'contrast-ink' && node.ink.theme.matrix ? [node.ink.theme.matrix] : []));
  expect(lists.size).toBe(1);
});

// A grid that drops a nested panel's warning shifts the next panel's offset; repaint then kept a warning about the previous theme in the nested panel's place.
it('drops a grid panel warning the new theme no longer raises, behind a nested grid', () => {
  const long = 'Pneumonoultramicroscopicsilicovolcanoconiosis'.repeat(2);
  const column = (id: string) => ({ id, type: 'column', data: { categories: [{ id: 'q1', label: long }, { id: 'q2', label: 'Q2' }], series: [{ id: 's', values: [10, 12] }] } });
  const theme = (focus: string) => ({ preset: 'standard', overrides: { color: { focus } } });
  const request = (focus: string) => ({ type: 'grid', theme: theme(focus), data: { panels: [
    { id: 'nested', type: 'grid', data: { panels: [column('c1'), column('c2')] }, options: { sharedAxis: 'category' } },
    { id: 'wf', type: 'waterfall', data: { items: [{ id: 'a', label: 'Start', type: 'total', value: 10 }, { id: 'd', label: 'Delta', value: 2 }, { id: 't', label: 'End', type: 'total' }] }, options: { highlight: ['d'] } },
  ] }, options: { columns: [1, 1], size: { width: 600, height: 1000 }, margin: { left: 0, right: 0, top: 0, bottom: 0 }, gutter: 0 } }) as never;
  const red = layoutResolvedRequest(resolveChartRequest(request('#d62728')));
  const blue = layoutResolvedRequest(resolveChartRequest(request('#1f5fbf')));
  if (red.refused || blue.refused) throw new Error('refused');
  expect(red.warnings.map(w => w.code)).toContain('highlight-reads-as-loss');
  expect(repaintGeometry(red, resolveTheme(theme('#1f5fbf') as never)).warnings.map(w => w.code)).toEqual(blue.warnings.map(w => w.code));
});

// With five or more parts, one part of a metric stack's focus column took the page colour, or two parts took the same colour.
it('keeps every part of a focus stack apart from the page and from the other parts', () => {
  for (const name of Object.keys(themes)) for (const state of ['focus', 'base'] as const) for (const count of [2, 3, 4, 5, 6, 7]) {
    const theme = resolveTheme(name as keyof typeof themes);
    const colors = Array.from({ length: count }, (_, index) => paintColor(theme, { token: 'focus', theme: { kind: 'focus-ramp', state, index, count } }));
    const shown = colors.map(color => contrastRatio(color, theme.color.background));
    const at = `${name} ${state} ${count}: ${colors.join(' ')}`;
    expect(shown, at).toEqual([...shown].sort((a, b) => b - a));
    expect(shown.at(-1), at).toBeGreaterThan(1.39);
    expect(Math.min(...colors.flatMap((color, i) => colors.slice(i + 1).map(other => palettePerceptualDistance(color, other)))), at).toBeGreaterThan(5);
  }
});

// The two palest parts of a to-date column washed out to one pale ground, so the reader could not tell them apart.
it('keeps the hatched parts of a to-date column as far apart as their keys', () => {
  const theme = resolveTheme('bridge');
  const layout = layoutResolvedRequest(resolveChartRequest({ type: 'column', data: {
    categories: [{ id: 'nov', label: 'Nov' }, { id: 'dec', label: 'Dec', partial: true }],
    series: [58, 29, 12, 8].map((value, i) => ({ id: `s${i}`, label: `Part ${i + 1}`, values: [value, value / 2] })),
  }, options: { variant: 'stacked', size: { width: 480, height: 420 } }, theme: 'bridge' }));
  if (layout.refused) throw new Error('refused');
  const parts = layout.scene.flatMap((node) => node.t === 'rect' && node.hatchGround ? [{ key: paintColor(theme, node.fill), ground: paintColor(theme, node.hatchGround) }] : []);
  expect(parts).toHaveLength(4);
  for (const [i, a] of parts.entries()) for (const b of parts.slice(i + 1)) {
    expect(palettePerceptualDistance(a.ground, b.ground), `${a.ground} ${b.ground}`).toBeGreaterThan(Math.min(6, palettePerceptualDistance(a.key, b.key)) - 0.6);
  }
});

// A type that draws a colour whose recipe its own core does not link throws, but only in an app that imports that one chart.
// A grid links every recipe: its panels can be of any type.
it('each chart core links the recipes of the colours it draws', async () => {
  for (const { type } of listCharts().filter(definition => definition.type !== 'grid')) {
    vi.resetModules();
    const { registeredType } = await import('../src/react/chartEntry');
    const { coreLoaders } = await import('../src/react/coreLoaders');
    const { getChart } = await import('../src/core/registry');
    const theme = await import('../src/core/theme');
    await import('../src/core/annotateEngine');
    await import('../src/core/themeShapeRules');
    await import('../src/core/geo/packs');
    registeredType(await coreLoaders[type]!());
    for (const fixture of getFixtures(type).filter(f => f.kind === 'example')) {
      const geometry = getChart(type)!.layout(fixture.data, { ...fixture.options, annotations: fixture.annotations ?? fixture.options?.annotations } as never);
      if (geometry.refused) continue;
      for (const node of geometry.scene as { fill?: Paint; stroke?: Paint; ink?: Paint }[]) {
        for (const paint of [node.fill, node.stroke, node.ink]) if (paint) expect(() => theme.paintColor(theme.resolveTheme('standard'), paint), `${type} ${fixture.id}`).not.toThrow();
      }
    }
  }
});
