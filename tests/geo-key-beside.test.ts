import { describe, expect, it } from 'vitest';
import '../src/core/charts';
import '../src/core/geo/packs';
import { getFixtures } from '../src/fixtures';
import { cachedFittedOutlineFrames } from '../src/core/geo/decode';
import { getGeoPack } from '../src/core/geo/packs';
import { withPlanInputs } from '../src/core/layoutPlan';
import { layoutResolvedRequest, resolveChartRequest } from '../src/core/request';
import { requireGeometry } from '../src/core/sizing';
import { choroplethOptionsSchema } from '../src/core/charts/choropleth/schema';

// On a wide slot a map or tile grid bound by the canvas height must not spend a key row of that
// height: an unnamed key stands beside it, and legend 'top' brings the row back.
describe('map key beside the map on a wide slot', () => {
  for (const [type, id] of [['choropleth', 'us-margin-wide-slot'], ['tilemap', 'us-state-tile-grid-wide-slot']] as const) {
    it(`${type}: the unnamed key stands right of the map, legend 'top' keeps the row`, () => {
      const fixture = getFixtures(type).find((item) => item.id === id)!;
      const keyX = (legend?: 'top') => {
        const request = { type, data: fixture.data, options: { ...fixture.options, ...(legend ? { legend } : {}) } };
        const geo = requireGeometry(layoutResolvedRequest(resolveChartRequest(request as never)));
        return { x: geo.legend!.rect.x / geo.size.width };
      };
      const beside = keyX();
      const row = keyX('top');
      expect(beside.x).toBeGreaterThan(0.5);
      expect(row.x).toBeLessThan(0.5);
    });
  }
});

// Resizing a map can leave finished layouts' projected outlines and label guards in memory.
it('releases fitted map frames when the layout returns', () => {
  const pack = getGeoPack('de-states');
  const request = resolveChartRequest({
    type: 'choropleth',
    data: { pack: pack.id, regions: [{ id: 'DE-BY', value: 80 }] },
    options: { size: { width: 878 } },
  });
  withPlanInputs(() => {
    requireGeometry(layoutResolvedRequest(request));
    expect(cachedFittedOutlineFrames(pack)).toBeGreaterThan(0);
  });
  expect(cachedFittedOutlineFrames(pack)).toBe(0);
});

// A key column the layout chose beside the tiles must not refuse a canvas that draws with the key row,
// and the overlay glyphs of its larger tiles must not hide the codes.
describe('tile map key column on a short canvas with overlays', () => {
  it('draws every code and every mark', () => {
    const codes = 'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE'.split(' ');
    const tones = ['good', 'bad', 'warn', 'neutral', 'info'] as const;
    const request = {
      type: 'tilemap',
      data: {
        pack: 'eu27',
        regions: codes.map((id, i) => (i % 9 === 0 ? { id, value: null, state: 'suppressed' } : i % 11 === 0 ? { id, value: null } : { id, value: i * 0.7 })),
        overlays: tones.map((tone, i) => ({ id: `o${i}`, at: { region: codes[i] }, glyph: { kind: 'status', status: tone === 'info' ? 'warn' : tone }, label: `Overlay ${tone}` })),
      },
      options: { title: 'Value by region', subtitle: { measure: 'Value by region', period: 'FY26' }, unit: '%', source: 'Invented data', classes: 7, scale: { kind: 'sequential' }, size: { width: 600, height: 328 }, overlayTones: { good: 'Ahead', bad: 'Behind', warn: 'At risk', neutral: 'Not started', info: 'Other' } },
    };
    const geo = requireGeometry(layoutResolvedRequest(resolveChartRequest(request as never)));
    expect(geo.labels.filter((label) => label.id.startsWith('category:') && label.hidden)).toEqual([]);
    expect((geo.marks as { overlays?: unknown[] }).overlays).toHaveLength(tones.length);
  });
});

// The key judged the data in words that the author never chose.
it('names the better side under the key only when the author sets the polarity', () => {
  const fixture = getFixtures('choropleth').find((item) => item.id === 'eu-inflation')!;
  const caption = (polarity?: string) => requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'choropleth', data: fixture.data, options: { ...fixture.options, scale: { kind: 'diverging', midpoint: 2, ...(polarity ? { polarity } : {}) } },
  } as never))).labels.find((label) => label.id === 'legend-caption')?.text;
  expect([caption(), caption('lowerIsBetter')]).toEqual([undefined, 'Lower is better.']);
});

// The map grew into the empty line under the key, its labels moved, and Washington lost its code.
it('places every label the same with and without the direction line', () => {
  const values = [null, 8.3, 17.4, -5.5, null, 4.6, 14.6, 12.8, -1.2, 4.2, -15.6, null, -8.2, null, 10.4, -13, -18.7, -5.4, 6.2, null, -13.8, -9.4, null, 17.6, 1.9];
  const regions = 'AK AZ CA DE GA HI ID IL IN LA MA MI MN NC NE NJ NV NY OK PA TX VA WA WI WV'.split(' ').map((code, index) => ({ id: `US-${code}`, value: values[index]!, ...(code === 'MI' ? { state: 'suppressed' } : {}) }));
  const labels = (polarity?: string) => requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'choropleth', data: { pack: 'us-states', regions },
    options: { title: 'Values', keyTitle: 'An authored key title', labels: 'all', scale: { kind: 'diverging', midpoint: 0, ...(polarity ? { polarity } : {}) }, size: { width: 554, height: 398 } },
  } as never))).labels.filter((label) => label.id !== 'legend-caption').map((label) => [label.id, label.text, label.hidden, label.rect]);
  expect(labels()).toEqual(labels('higherIsBetter'));
});

describe('choropleth lookup keys', () => {
  const regions = [{ id: 'DE-BY', value: 80 }, { id: 'DE-NW', value: 70 }, { id: 'DE-BE', value: 60 }, { id: 'DE-HH', value: 50 }, { id: 'DE-HB', value: 40 }, { id: 'DE-SL', value: 30 }, { id: 'DE-TH', value: 20 }, { id: 'DE-ST', value: 10 }];
  const draw = (options: object) => requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'choropleth', data: { pack: 'de-states', regions }, options: { title: 'States', valueTable: 'side', size: { width: 960, height: 540 }, ...options } })));
  const rows = (geometry: ReturnType<typeof draw>) => geometry.labels.filter((label) => label.id.startsWith('value-table-code:')).sort((a, b) => a.rect.x - b.rect.x || a.rect.y - b.rect.y).map((label) => label.text);
  // A hidden row must keep the top group ranked on all regions, and warn once that its map code has no name.
  it('keeps the map whole and warns once', () => {
    const all = draw({});
    const hidden = draw({ rowVisibility: { 'DE-BY': false } });
    expect(rows(hidden)).toEqual(rows(all).slice(1));
    expect((hidden.marks as { regions: { id: string; value: number | null }[] }).regions.find((region) => region.id === 'DE-BY')?.value).toBe(80);
    expect(hidden.warnings.filter((warning) => warning.code === 'choropleth-lookup-partial')).toHaveLength(1);
  });
  // A warning must say what happened: an unknown id hides nothing, and a rename reaches the map with no table.
  it('tells an unknown hidden id and a rename without a table the truth', () => {
    expect(draw({ rowVisibility: { nope: false } }).warnings.map((warning) => warning.code)).not.toContain('choropleth-lookup-partial');
    const renamed = draw({ valueTable: false, rowOverrides: { 'DE-BE': { label: 'Capital' } } });
    expect(renamed.warnings.map((warning) => warning.code)).not.toContain('generated-id-unknown');
    expect((renamed.marks as { regions: { id: string; name: string }[] }).regions.find((region) => region.id === 'DE-BE')?.name).toBe('Capital');
  });
  // Swatch and code print no head, so these fields would be accepted and do nothing.
  it.each([['code', 'label'], ['code', 'headAlign'], ['swatch', 'label'], ['swatch', 'headAlign']])('refuses %s.%s', (id, field) => {
    const parsed = choroplethOptionsSchema.safeParse({ columnOverrides: { [id]: { [field]: field === 'label' ? 'Name' : 'left' } } });
    expect(parsed.success).toBe(false);
  });
  // The lookup and the map must print one name for a renamed region.
  it('renames a region in the lookup and on the map', () => {
    const geometry = draw({ rowOverrides: { 'DE-BE': { label: 'Capital' } }, labels: 'all' });
    const texts = geometry.labels.filter((label) => !label.hidden && label.owner.categoryId === 'DE-BE').map((label) => label.text);
    expect(texts.filter((text) => text.includes('Capital')).length).toBeGreaterThanOrEqual(2);
    expect(texts.filter((text) => text === 'BE')).toEqual([]);
  });
  it('moves a named row to the top and warns on an unknown id', () => {
    const geometry = draw({ rowOrder: ['DE-ST', 'nope'] });
    expect(rows(geometry)[0]).toBe(rows(draw({})).at(-1));
    expect(rows(geometry)).toHaveLength(8);
    expect(geometry.warnings.map((warning) => warning.code)).toContain('generated-id-unknown');
  });
  it('drops the unit caption with the value column', () => {
    const geometry = draw({ unit: '$bn', columnVisibility: { value: false } });
    expect(geometry.labels.filter((label) => label.id.startsWith('value-table-value:') || label.id.startsWith('value-table-unit:'))).toEqual([]);
    expect(geometry.warnings.filter((warning) => warning.code === 'choropleth-lookup-partial')).toHaveLength(1);
  });
  // Prevents an automatic value table on a short pinned canvas from stacking under the map and shrinking it to a thumbnail when the table-free map shows every value.
  it('turns off an automatic stacked value table on a pinned canvas when it would shrink the map', () => {
    const fixture = getFixtures('choropleth').find((item) => item.id === 'german-states-revenue')!;
    const at = (valueTable: 'auto' | false, height = 420) => requireGeometry(layoutResolvedRequest(resolveChartRequest({
      type: 'choropleth', data: fixture.data, options: { ...fixture.options, size: { width: 600, height }, valueTable },
    } as never))) as ReturnType<typeof draw> & { derived: { mapFrame: { w: number; h: number } } };
    const auto = at('auto');
    const off = at(false);
    expect(auto.derived.mapFrame.h).toBeGreaterThanOrEqual(off.derived.mapFrame.h);
    expect(auto.labels.filter((label) => label.slot === 'valueTable')).toEqual([]);
    expect(auto.warnings).toEqual([]);
    const open = requireGeometry(layoutResolvedRequest(resolveChartRequest({
      type: 'choropleth', data: fixture.data, options: { ...fixture.options, size: { width: 600 }, valueTable: 'auto' },
    } as never)));
    const tall = at('auto', open.size.height);
    expect(tall.labels.some((label) => label.slot === 'valueTable' && !label.hidden)).toBe(true);
    expect(tall.derived.mapFrame.h).toBeGreaterThanOrEqual(at(false, open.size.height).derived.mapFrame.h);
  });
});

// The longer list pushed the joint highest value off the map and into the bare count.
it('a region with a label on the map keeps its value in the picture when the list grows', () => {
  const fixture = getFixtures('choropleth').find((item) => item.id === 'us-margin-versus-target')!;
  const map = requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'choropleth', data: fixture.data, options: { ...fixture.options, size: { width: 800, height: 450 } },
  } as never)));
  expect(map.labels.find((label) => label.id === 'small-members:more')?.text).toMatch(/^and \d+ more$/);
  const drawn = new Set(map.labels.filter((label) => !label.hidden).map((label) => label.owner.categoryId));
  expect(['AK', 'NC', 'MN', 'CA', 'VA', 'HI'].filter((code) => !drawn.has(`US-${code}`))).toEqual([]);
});

// A larger map took the room of the list, so values that the smaller map printed were only counted.
it.each([['us-margin-by-state', 720, 480, 51], ['us-margin-versus-target', 720, 480, 42], ['us-margin-wide-slot', 800, 450, 36]])(
  '%s at %i x %i px: a larger map costs no value', (id, width, height, values) => {
    const fixture = getFixtures('choropleth').find((item) => item.id === id)!;
    const map = requireGeometry(layoutResolvedRequest(resolveChartRequest({ type: 'choropleth', data: fixture.data, options: { ...fixture.options, target: undefined, size: { width, height } } } as never)));
    expect(map.labels.filter((label) => !label.hidden && label.owner.categoryId && /\d/.test(label.text)).length).toBeGreaterThanOrEqual(values);
  });

// A marker without room on the map turned the value table into a list that prints 9 of the 20 values.
it('keeps the automatic value table of a map that leaves a marker out', () => {
  const values = { AK: -4333, AL: -993, AZ: -3438, CA: -1110, DE: 4127, GA: -3928, IN: 1594, LA: null, MD: 1767, ME: -88, MS: -1664, NC: 725, NY: -831, OH: -1859, OR: 2620, SD: -2098, TN: -4170, UT: null, VA: -4336, WA: -3158 };
  const map = requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'choropleth',
    data: {
      pack: 'us-states', regions: Object.entries(values).map(([code, value]) => ({ id: `US-${code}`, value, ...(value === null ? { state: code === 'LA' ? 'na' : 'suppressed' } : {}) })),
      overlays: ['DE', 'SD', 'AL', 'IN', 'MD'].map((code) => ({ id: code, at: { region: `US-${code}` }, glyph: { kind: 'marker' }, label: 'Site' })),
    },
    options: { title: 'Sites by state', subtitle: { measure: 'Change against plan', period: '2025', unit: 'points' }, scale: { kind: 'sequential' }, regionValues: false, footnotes: ['Regions without a value did not report.'], size: { width: 637, height: 420 } },
  } as never)));
  expect(map.labels.filter((label) => label.id.startsWith('value-table-value:') && !label.hidden)).toHaveLength(20);
});

// On a slide, the list left out most of the unlabelled regions without a word, or held every region
// and shrank the map to a thumbnail.
it.each([
  ['europe-inflation', 960, 0], ['us-margin-wide-slot', 960, 0], ['us-margin-by-state', 960, 0], ['us-margin-versus-target', 888, 1],
])('%s at %i px: the list names or counts every region without a label', (id, width, counted) => {
  const fixture = getFixtures('choropleth').find((item) => item.id === id)!;
  const map = requireGeometry(layoutResolvedRequest(resolveChartRequest({
    type: 'choropleth', data: fixture.data, options: { ...fixture.options, target: 'slide', size: { width, height: Math.round(width * 0.5625) } },
  } as never)));
  const hidden = map.labels.filter((label) => label.hidden).length;
  const more = map.labels.find((label) => label.id === 'small-members:more')?.text;
  expect(more).toBe(counted ? `and ${hidden} more` : undefined);
  if (!counted) expect(hidden).toBe(0);
  expect((map.derived as { mapFrame: { h: number } }).mapFrame.h).toBeGreaterThan(150);
});
