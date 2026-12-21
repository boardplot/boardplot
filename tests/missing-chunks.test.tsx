// @vitest-environment jsdom
// A tab from before a redeploy asks for files that are gone: a chart that fetches a part of itself then must not
// take the host's page down, and must not say "Loading" for good.
import { act, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { getFixtures } from '../src/fixtures';
import { CohortChart } from '../src/react/charts/cohort';
import { DotChart } from '../src/react/charts/dot';

vi.mock('../src/react/PinnedGutter', () => { throw new Error('chunk 404'); });
vi.mock('../src/react/CohortWindow', () => { throw new Error('chunk 404'); });

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

async function mounted(element: ReactElement, check: (host: HTMLElement) => void | Promise<void>): Promise<void> {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<><h1>Page</h1>{element}</>));
    await wait(200);
    await check(host);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
}
const wait = (ms: number) => act(async () => { await new Promise(done => setTimeout(done, ms)); });

it('draws a scrolling chart without its pinned labels and a cohort without its period window when their files are missing', async () => {
  const dot = getFixtures('dot')[0]!;
  const { size: _size, ...options } = dot.options as Record<string, unknown>;
  await mounted(<DotChart data={dot.data} {...options} target="dashboard" size={{ width: 200 }} />, host => {
    expect(host.querySelector('h1')).not.toBeNull();
    expect(host.querySelector('[data-bp-scroll] svg[data-bp-chart]')).not.toBeNull();
  });
  const cohort = getFixtures('cohort').find(item => item.id === 'saas-logo-retention')!;
  await mounted(<CohortChart data={cohort.data} {...cohort.options as object} target="dashboard" size={{ width: 320 }} />, host => {
    expect(host.querySelector('h1')).not.toBeNull();
    expect(host.querySelector('svg[data-bp-chart]')).not.toBeNull();
  });
});
