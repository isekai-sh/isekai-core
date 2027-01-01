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

  it('puts the runs of an hourly automation in one row, but not what went wrong', async () => {
    const at = (hour: number) => `2026-12-20T${String(hour).padStart(2, '0')}:00:00.000Z`;
    const hourly = { id: 'mira-a1', name: 'Hourly' };
    open('full', '', ({ data }) => {
      data.runs = [8, 7, 6, 5, 4, 3].map((hour) =>
        aRun({ id: `h${hour}`, automation: hourly, plannedFor: at(hour) })
      );
      Object.assign(data.runs[2], {
        outcome: 'nothing',
        taken: 0,
        wentOut: 0,
        reason: { code: 'no_images', text: 'No Ready images were left.' },
        sample: [],
      });
    });
    const folded = (await screen.findByText('5 runs, 5 of 5 went out')).closest('li')!;
    expect(screen.getByText(/0 of 1 went out\. No Ready images were left\./)).toBeVisible();
    expect(screen.queryByText('1 of 1 went out')).toBeNull();
    fireEvent.click(within(folded).getByRole('button', { name: 'Show runs' }));
    expect(screen.getAllByText('1 of 1 went out')).toHaveLength(5);
  });

  it('does not say that nothing went out for the runs of older versions', async () => {
    open('full', '', ({ data }) => {
      data.runs = [8, 7, 6, 5].map((hour) =>
        aRun({
          id: `h${hour}`,
          automation: { id: 'mira-a1', name: 'Hourly' },
          plannedFor: `2026-12-20T0${hour}:00:00.000Z`,
          wentOut: 0,
          detailed: false,
          sample: [],
        })
      );
    });
    expect(await screen.findByText('4 runs, 4 images taken')).toBeVisible();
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
          automation: { id: `a${index}`, name: `Run ${index}` },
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
