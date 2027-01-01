import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { aRun, inMinutes } from '@/fixtures/rows';
import type { Scenario } from '@/fixtures/world';
import { signInToFakeApi } from '@/test-helpers/fake-api';
import { expectReasonAndRetry, renderAt, startOutage } from '@/test-helpers/outage';
import HistoryPage from './HistoryPage';

type Fake = ReturnType<typeof signInToFakeApi>;
function open(scenario: Scenario = 'full', query = '', prepare?: (fake: Fake) => void) {
  const fake = signInToFakeApi(scenario);
  prepare?.(fake);
  renderAt(`/automations/history${query}`, '/automations/history', <HistoryPage />);
  return fake;
}

describe('HistoryPage', () => {
  const errors = vi.spyOn(console, 'error');
  beforeEach(() => void errors.mockImplementation(() => {}));
  afterEach(() => {
    vi.unstubAllGlobals();
    errors.mockReset();
  });

  it('lists every run, also those that posted nothing, with the reason', async () => {
    open();
    expect(await screen.findByText(/0 of 5 went out\. No Ready images were left\./)).toBeVisible();
    expect(screen.getByText(/4 runs missed/).closest('li')).toHaveTextContent(
      /4 runs missed, \d\d:\d\d to .*\d\d:\d\d\. The server was off\./
    );
    expect(screen.getByText(/No details were kept before this version\./)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Add images' })).toBeVisible();
  });

  it('opens a run with what became of each post', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: /1 of 1 went out/ }));
    expect(await screen.findByText(/^Went out/)).toBeVisible();
  });

  it('filters by automation and by problems', async () => {
    const { sent } = open('full', '?automation=mira-a2');
    await screen.findByText(/0 of 5 went out/);
    expect(screen.queryByText(/1 of 1 went out/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Automation'), { target: { value: 'mira-a1' } });
    await screen.findByText(/1 of 1 went out/);
    fireEvent.click(screen.getByLabelText('Only problems'));
    await waitFor(() => expect(screen.queryByText(/1 of 1 went out/)).toBeNull());
    expect(await screen.findByText(/4 runs missed/)).toBeVisible();
    expect(sent.some(({ url }) => /problems=1/.test(url) && /mira-a1/.test(url))).toBe(true);
  });

  it('loads older runs', async () => {
    let intersect = () => {};
    const Original = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver = class extends Original {
      constructor(callback: IntersectionObserverCallback) {
        super(callback);
        intersect = () => callback([{ isIntersecting: true } as IntersectionObserverEntry], this);
      }
    };
    open('full', '', ({ data }) => {
      data.runs = Array.from({ length: 30 }, (_, index) =>
        aRun({
          id: `r${index}`,
          automation: { id: 'mira-a1', name: `Run ${index}` },
          plannedFor: inMinutes(-index * 60, new Date()),
        })
      );
    });
    expect(await screen.findByText('Run 24')).toBeVisible();
    expect(screen.queryByText('Run 29')).toBeNull();
    act(() => intersect());
    expect(await screen.findByText('Run 29')).toBeVisible();
    globalThis.IntersectionObserver = Original;
  });

  it('has nothing to show before the first run', async () => {
    open('empty');
    expect(await screen.findByText('No automation has run yet')).toBeVisible();
  });

  it('has a way out of a filter without results', async () => {
    open('full', '?automation=mira-a3&problems=1');
    expect(await screen.findByText('No problems')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
    const today = await screen.findByText(/1 of 1 went out/);
    expect(within(today.closest('li')!).getByText('Daily gallery')).toBeVisible();
  });

  it('gives the reason and another try when it cannot be loaded', async () => {
    signInToFakeApi();
    const outage = startOutage({ items: [], next: null, automations: [] });
    renderAt('/automations/history', '/automations/history', <HistoryPage />);
    await expectReasonAndRetry(
      outage,
      'The history could not be loaded',
      /No automation has run yet/
    );
  });
});
