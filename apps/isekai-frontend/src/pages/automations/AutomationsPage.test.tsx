import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { notify } from '@/components/shared/notify';
import type { Scenario } from '@/fixtures/world';
import { signInToFakeApi } from '@/test-helpers/fake-api';
import { expectReasonAndRetry, renderAt, startOutage } from '@/test-helpers/outage';
import AutomationsPage from './AutomationsPage';

vi.mock('@/components/shared/notify', () => ({ notify: vi.fn() }));
const said = (text: string | RegExp) =>
  waitFor(() =>
    expect(vi.mocked(notify).mock.lastCall?.[0]).toMatch(
      typeof text === 'string' ? new RegExp(`^${text}$`) : text
    )
  );
const lastUndo = () => vi.mocked(notify).mock.lastCall![1]!.undo!;

function open(
  scenario: Scenario = 'full',
  prepare?: (fake: ReturnType<typeof signInToFakeApi>) => void
) {
  const fake = signInToFakeApi(scenario);
  prepare?.(fake);
  renderAt(
    '/automations',
    '/automations',
    <>
      <AutomationsPage />
    </>
  );
  const writes = () =>
    fake.sent.filter(({ method, url }) => method !== 'GET' && !url.endsWith('/preview'));
  return { ...fake, writes };
}
const row = async (name: string) => {
  const link = await screen.findByRole('link', { name });
  return within(link.closest('li')!);
};
async function choose(name: string, item: string) {
  const button = (await row(name)).getByRole('button', { name: `More for ${name}` });
  fireEvent.keyDown(button, { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
}

describe('AutomationsPage', () => {
  const errors = vi.spyOn(console, 'error');
  beforeEach(() => void errors.mockImplementation(() => {}));
  afterEach(() => {
    vi.unstubAllGlobals();
    errors.mockReset();
  });

  it('says what each does, when it posts next and how the last time went', async () => {
    open();
    const gallery = await row('Daily gallery');
    expect(gallery.getByText(/3 posts a day, at 10:30, 15:30 and 20:30/)).toBeVisible();
    expect(gallery.getByText(/^Next:/)).toHaveTextContent(/(10:30|15:30|20:30)$/);
    expect(gallery.getByText(/^Last:/)).toHaveTextContent('1 of 1 went out');
    expect((await row('Old set')).getByText('Off')).toBeVisible();
  });

  it('never shows one for subscribers as fine without the browser helper', async () => {
    open();
    const tall = await row('Friday for Tall');
    expect(tall.getByRole('switch')).toBeChecked();
    expect(tall.getByText(/Cannot post: browser helper not seen/)).toBeVisible();
    expect(tall.getByRole('link', { name: 'How to fix' })).toHaveAttribute(
      'href',
      '/settings/connections'
    );
    expect(tall.queryByText(/^Next:/)).toBeNull();
  });

  it('turns on from a stale tab without turning anything off (M9)', async () => {
    const { data, writes } = open();
    const old = await row('Old set');
    // Somebody else turned it on meanwhile
    Object.assign(data.automations[2], { on: true });
    fireEvent.click(old.getByRole('switch'));
    await waitFor(() => expect(old.getByRole('switch')).toBeChecked());
    expect(writes()).toMatchObject([{ url: '/automations/mira-a3/state', body: { on: true } }]);
    expect(data.automations[2].on).toBe(true);
    await said(/^Old set is on\. Next: .* GMT\+7$/);
  });

  it('turns off with a way back, and the row stays where it is', async () => {
    const { data } = open();
    fireEvent.click((await row('Daily gallery')).getByRole('switch'));
    await said('Daily gallery is off');
    expect((await row('Daily gallery')).getByText('Off')).toBeVisible();
    await act(async () => void (await lastUndo()()));
    await waitFor(() => expect(data.automations[0].on).toBe(true));
    const names = screen.getAllByRole('switch').map((item) => item.getAttribute('aria-label'));
    expect(names[0]).toContain('Daily gallery');
  });

  it('shows what is true if the switch fails, with the reason', async () => {
    const { data } = open('full', ({ data }) => (data.automations[2].schedule = []));
    const old = await row('Old set');
    fireEvent.click(old.getByRole('switch'));
    await said('Old set: Add a time');
    expect(old.getByRole('switch')).not.toBeChecked();
    expect(data.automations[2].on).toBe(false);
  });

  it('keeps the notice of the update until it is dismissed', async () => {
    const { data } = open();
    const old = await row('Old set');
    expect(old.getByText(/Was "3 a day" starting at midnight/)).toBeVisible();
    fireEvent.click(old.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(old.queryByText(/starting at midnight/)).toBeNull());
    expect(data.automations[2].notice).toBeNull();
  });

  it('says how long the images last, which one takes the most, and can stop all', async () => {
    open('full', ({ data }) =>
      Object.assign(data.automations[1], {
        name: 'Hourly',
        schedule: [{ posts: 2, everyMinutes: 60, days: [] }],
      })
    );
    expect(await screen.findByText(/^Ready images last/)).toBeVisible();
    expect(screen.getByText('Hourly takes the most: about 48 a day.')).toBeVisible();
    fireEvent.click(await screen.findByRole('button', { name: 'Pause posting' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent(/automations skip their times/);
  });

  it('sends to Review when nothing is Ready but images wait there', async () => {
    open('full', ({ data }) => {
      data.posts = data.posts.filter(({ state }) => state !== 'ready');
    });
    expect(await screen.findByText(/No Ready images are left for your automations/)).toBeVisible();
    const links = await screen.findAllByRole('link', { name: /^Review \d+ images?$/ });
    expect(links[0]).toHaveAttribute('href', '/review');
  });

  it('copies one, and opens the copy, which is off', async () => {
    const { data } = open();
    await choose('Daily gallery', 'Duplicate');
    await waitFor(() => expect(window.location.pathname).toMatch(/^\/automations\/automation-new/));
    await said(/^This is the copy of Daily gallery\. It is off/);
    expect(data.automations[3].on).toBe(false);
    expect(data.automations[3].schedule).toEqual(data.automations[0].schedule);
  });

  it('asks before it deletes, and keeps it after an error', async () => {
    const { data, api } = open();
    await choose('Old set', 'Delete');
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete Old set?' });
    expect(data.automations).toHaveLength(3);

    api.world.scenario = 'failing';
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Something went wrong');
    expect(data.automations).toHaveLength(3);

    api.world.scenario = 'full';
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Old set' })).toBeNull());
    expect(data.automations).toHaveLength(2);
  });

  it('runs now with the number that is shown, limited when the field is left (FL6)', async () => {
    const { writes } = open();
    await choose('Daily gallery', 'Run now');
    const dialog = await screen.findByRole('alertdialog');
    const field = within(dialog).getByLabelText('Number of images');
    fireEvent.change(field, { target: { value: '' } });
    expect(field).toHaveValue('');
    fireEvent.change(field, { target: { value: '500' } });
    expect(field).toHaveValue('500');
    fireEvent.blur(field);
    expect(field).toHaveValue('100');
    fireEvent.change(field, { target: { value: '5' } });
    fireEvent.blur(field);

    expect(dialog).toHaveTextContent('public at once');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Post 5 images to mira' }));
    await said('Daily gallery takes 5 images within a minute');
    expect(
      await (await row('Daily gallery')).findByText('Run now: starts within a minute')
    ).toBeVisible();
    expect(writes()).toMatchObject([{ url: '/automations/mira-a1/run', body: { posts: 5 } }]);
  });

  it('says why it cannot run now', async () => {
    open('paused');
    const button = (await row('Daily gallery')).getByRole('button', { name: /^More/ });
    fireEvent.keyDown(button, { key: 'Enter' });
    expect(await screen.findByRole('menuitem', { name: /Run now/ })).toHaveTextContent(
      'Posting is paused'
    );
  });

  it('explains itself when there is none', async () => {
    open('empty');
    expect(await screen.findByText('Nothing posts by itself yet')).toBeVisible();
    expect(screen.getByRole('link', { name: 'New automation' })).toHaveAttribute(
      'href',
      '/automations/new'
    );
  });

  it('gives the reason and another try when it cannot be loaded', async () => {
    signInToFakeApi();
    const outage = startOutage({ automations: [] });
    renderAt('/automations', '/automations', <AutomationsPage />);
    await expectReasonAndRetry(
      outage,
      'Automations could not be loaded',
      /Nothing posts by itself yet/
    );
  });
});
