import { expect, it } from 'vitest';
import { layoutResolvedRequest, renderSvg, resolveChartRequest } from '../src/index';
import { layoutLikert } from '../src/core/charts/likert/layout';
import { getFixtures } from '../src/fixtures';
import { render } from '../src/cli/render';
import { contrastRatio } from '../src/core/color';
import type { Paint } from '../src/core/types/scene';
import { paintColor, resolveTheme } from '../src/core/theme';
import { markVisibilityFloor } from '../src/core/markVisibility';

// The example subtitles stated one neutral treatment, so the other Neutral setting drew a sentence that contradicted the bars.
it('likert examples state the neutral treatment of the option, not the one they were authored with', () => {
  for (const [id, other, stale] of [
    ['employee-engagement-5pt', 'exclude', 'split across the centre line'],
    ['customer-effort-7pt', 'split', 'bars do not sum to the base'],
  ] as const) {
    const fixture = getFixtures('likert').find((item) => item.id === id)!;
    const request = resolveChartRequest({ type: 'likert', data: fixture.data, options: { ...(fixture.options as object), neutral: other } });
    const result = layoutResolvedRequest(request);
    if (result.refused) throw new Error(`${id} refused`);
    expect(renderSvg(result, request.theme), id).not.toContain(stale);
  }
});

// A narrower plot (the base column) hid 14% shares that still fit their segments at the 11 px floor; a readable value must draw.
it('likert steps a share too wide for its segment down to the reader floor instead of hiding it', () => {
  const fixture = getFixtures('likert').find((item) => item.id === 'torture-likert-degenerate')!;
  const result = layoutResolvedRequest(resolveChartRequest({ type: 'likert', data: fixture.data, options: fixture.options as object }));
  if (result.refused) throw new Error('torture-likert-degenerate refused');
  const shares = result.labels.filter((label) => label.kind === 'segment' && label.owner.categoryId === 'tiny');
  expect(shares.filter((label) => label.hidden).map((label) => label.owner.seriesId)).toEqual([]);
  expect(shares.find((label) => label.owner.seriesId === 'likert:d')?.font?.size).toBe(11);
});

// A zero answer beside the centre line claimed room there, so the widest neutral segment lost its share.
it('likert prints a split neutral share beside a negative answer of zero', () => {
  const scale = ['--', '-', '0', '+', '++'].map((label, i) => ({ id: `o${i}`, label, ...(i === 2 ? { role: 'neutral' as const } : {}) }));
  const result = layoutLikert({ scale, items: [{ id: 'north', values: [0, 33, 39, 15, 33] }, { id: 'south', values: [5, 33, 30, 15, 33] }] }, { values: 'counts', size: { width: 720, height: 300 } });
  expect(result.labels.filter((label) => label.owner.categoryId === 'north' && label.kind === 'segment' && !label.hidden).map((label) => label.text)).toContain('33%');
});

// The default ramp failed its own adjacent-colour floor: the neutral beside the mildest agree on a light page, and the two mildest options on a dark page with the neutral excluded.
it('likert default ramp clears the adjacent-colour floor with the neutral split or excluded, light and dark', () => {
  for (const [id, theme] of [['employee-engagement-5pt', undefined], ['customer-effort-7pt', 'standard-dark']] as const) {
    const fixture = getFixtures('likert').find((item) => item.id === id)!;
    const body = render({ spec: { type: 'likert', data: fixture.data, options: { ...(fixture.options as object), ...(theme ? { theme } : {}) } } }).body as { warnings: { code: string }[] };
    expect(body.warnings.map((warning) => warning.code), `${id} ${theme}`).not.toContain('series-adjacent-similar');
  }
});

// Moving the neutral apart from its neighbours washed it toward the page past the mark floor, so the segment nearly vanished.
it('likert neutral keeps the mark floor while it steps apart from its neighbours', () => {
  const fixture = getFixtures('likert').find((item) => item.id === 'employee-engagement-5pt')!;
  const request = resolveChartRequest({ type: 'likert', data: fixture.data, options: { ...(fixture.options as object), theme: { preset: 'bridge', overrides: { color: { neutralMark: '#3779b1' } } } } });
  const result = layoutResolvedRequest(request);
  if (result.refused) throw new Error('employee-engagement-5pt refused');
  const fill = /data-id="mark:[^"]+:likert:n:pos"[^>]*fill="(#[0-9a-fA-F]{6})"/.exec(renderSvg(result, request.theme))![1]!;
  expect(contrastRatio(fill, request.theme.color.background)).toBeGreaterThanOrEqual(markVisibilityFloor(request.theme.color.background));
});

// The net column beside a key at the right took the seat of the longest bar's outer share, and the share disappeared.
it('likert keeps the outer share of its longest bar beside a key at the right', () => {
  const data = { scale: [1, 2, 3, 4].map((n) => ({ id: `o${n}`, label: `Option ${n}` })),
    items: [[1, 8, 6, 5], [3, 2, 12, 2], [5, 6, 3, 4]].map((values, i) => ({ id: `q${i}`, label: `The people I work with every day give me the help I need, question ${i + 1}`, values, n: 800 })) };
  for (const width of [400, 720]) {
    const { labels } = layoutLikert(data, { title: 'Survey', values: 'counts', legend: 'right', size: { width } } as never);
    expect(labels.find((label) => label.id === 'segment:likert:o4:q1')?.hidden, `${width}`).toBeUndefined();
  }
});

// A key beside the plot printed over the net column (right) or over the statements above the bars (left, on a card).
it('likert keeps its columns and stacked statements clear of a key beside the plot', () => {
  const fixture = getFixtures('likert').find((item) => item.id === 'manager-review-4pt')!;
  for (const [legend, width] of [['right', 720], ['right', 400], ['left', 400]] as const) {
    const result = layoutLikert(fixture.data as never, { ...(fixture.options as object), legend, size: { width, height: 460 } } as never);
    const key = result.legend!.rect;
    const over = result.labels.filter(({ hidden, rect }) => !hidden && rect.x < key.x + key.w && rect.x + rect.w > key.x && rect.y < key.y + key.h && rect.y + rect.h > key.y);
    expect(over.map((label) => label.text), `${legend} ${width}`).toEqual([]);
  }
});

// Callouts were placed before the net column and the stacked statements, so their text printed over a net value, its head or a statement.
// An inner answer's callout must still draw: its line through the other shares once dropped it.
it('likert seats a callout clear of the net column and the stacked statements', () => {
  const scale = ['--', '-', '0', '+', '++'].map((label, i) => ({ id: `o${i}`, label, ...(i === 2 ? { role: 'neutral' as const } : {}) }));
  const data = { scale, items: [['Goals', 5, 10, 20, 40, 25], ['Pay is fair', 30, 25, 20, 15, 10], ['Tools work', 10, 20, 20, 30, 20]].map(([label, ...values], i) => ({ id: `q${i}`, label: String(label), values: values as number[] })) };
  for (const [seriesId, categoryId, width, height] of [['o4', 'q0', 1200, 500], ['o1', 'q2', 480, undefined], ['o2', 'q1', 960, undefined]] as const) {
    const { labels } = layoutLikert(data, { values: 'counts', size: { width, ...(height ? { height } : {}) }, annotations: [{ id: 'x', kind: 'callout', at: { categoryId, seriesId }, text: 'New laptops' }] } as never);
    const note = labels.find((label) => label.id === 'annotation:x')!;
    expect(note.hidden, seriesId).toBeUndefined();
    const over = labels.filter(({ hidden, rect }) => !hidden && rect !== note.rect && rect.x < note.rect.x + note.rect.w && rect.x + rect.w > note.rect.x && rect.y < note.rect.y + note.rect.h && rect.y + rect.h > note.rect.y);
    expect(over.map((label) => label.text), seriesId).toEqual([]);
  }
});

// On a dark page a mild "Disagree" outshone "Strongly disagree", while the agree side faded toward the page.
it('likert options fade toward the page on both sides of a dark ramp', () => {
  for (const [id, preset] of [['employee-engagement-5pt', 'bridge-dark'], ['employee-engagement-5pt', 'standard-dark'], ['customer-effort-7pt', 'bridge-dark']] as const) {
    const fixture = getFixtures('likert').find((item) => item.id === id)!;
    const theme = resolveTheme(preset);
    const { legend, scene } = layoutLikert(fixture.data as never, { ...(fixture.options as object), neutral: 'split', theme: preset } as never);
    const seen = legend!.items.map((item) => contrastRatio(paintColor(theme, (scene.find((node) => node.id === item.swatchNodeId) as { fill: Paint }).fill), theme.color.background));
    const half = (seen.length - 1) / 2;
    for (const side of [seen.slice(0, half), seen.slice(half + 1).reverse()]) expect(side, `${id} ${preset}`).toEqual([...side].sort((a, b) => b - a));
  }
});

// Two brackets over the same two waves stood side by side on a card, so the bars shrank to stubs and an arrowhead covered a net value.
it('likert comparisons of the same two waves share one bracket beside the net values', () => {
  const fixture = getFixtures('likert').find((item) => item.id === 'dated-survey-comparison')!;
  const result = layoutResolvedRequest(resolveChartRequest({ type: 'likert', data: fixture.data, options: { ...(fixture.options as object), size: { width: 340 } } } as never));
  if (result.refused) throw new Error('refused');
  expect(result.scene.filter((node) => node.part === 'bracket')).toHaveLength(1);
  const [growth, gap] = ['growth', 'gap'].map((id) => result.labels.find((label) => label.id === `annotation:${id}`)!);
  expect([growth!.hidden, gap!.hidden]).toEqual([undefined, undefined]);
  expect(gap!.rect.y).toBeGreaterThanOrEqual(growth!.rect.y + growth!.rect.h);
  const nets = result.labels.filter((label) => label.kind === 'grandTotal').map((label) => label.rect.x + label.rect.w);
  const arrow = result.scene.find((node) => node.part === 'bracket') as { d: string };
  expect(Number(/^M([\d.]+)/.exec(arrow.d)![1])).toBeGreaterThan(Math.max(...nets));
});

// A net head wider than its column, on the statements' side of the bars, printed over the first statement.
it('likert keeps the net head clear of the statements where the net column stands before the bars', () => {
  const fixture = getFixtures('likert').find((item) => item.id === 'torture-long-labels')!;
  const { labels } = layoutLikert(fixture.data as never, { ...(fixture.options as object), columnOrder: ['net', 'plot', 'base'], size: { width: 700 } } as never);
  const [head, first] = ['likert:netHead', 'category:credit'].map((id) => labels.find((label) => label.id === id)!.rect);
  expect(first!.x + first!.w).toBeLessThanOrEqual(head!.x);
});

// A share past the end of its bar printed in the card margin or over a base value.
it('likert keeps an outside share inside the card and clear of the columns', () => {
  for (const [id, options, width, label] of [
    ['dated-survey-comparison', {}, 480, 'segment:likert:sd:after'],
    ['customer-effort-7pt', { columnOrder: ['net', 'plot', 'base'] }, 500, 'segment:likert:vlow:renewal'],
    ['column-overrides', { columnOrder: ['base', 'net', 'plot'], summary: 'none' }, 600, 'segment:likert:sd:growth'],
  ] as const) {
    const fixture = getFixtures('likert').find((item) => item.id === id)!;
    const result = layoutResolvedRequest(resolveChartRequest({ type: 'likert', data: fixture.data, options: { ...(fixture.options as object), ...options, size: { width } } } as never));
    if (result.refused) throw new Error(`${id} refused`);
    const { rect, hidden } = result.labels.find((item) => item.id === label)!;
    expect(hidden, id).toBeUndefined();
    expect(rect.x, id).toBeGreaterThanOrEqual(15.5);
    expect(rect.x + rect.w, id).toBeLessThanOrEqual(width - 15.5);
    const over = result.labels.filter((item) => !item.hidden && item.id !== label && item.rect.x < rect.x + rect.w && item.rect.x + item.rect.w > rect.x && item.rect.y < rect.y + rect.h && item.rect.y + item.rect.h > rect.y);
    expect(over.map((item) => item.text), id).toEqual([]);
  }
});
