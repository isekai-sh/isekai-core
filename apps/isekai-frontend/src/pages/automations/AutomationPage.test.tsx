import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import type { AutomationRow } from '@isekai/shared/api';
import { notify } from '@/components/shared/notify';
import { automationKeys } from '@/lib/query-keys';
import { signInToFakeApi } from '@/test-helpers/fake-api';
import { createTestQueryClient } from '@/test-helpers/test-utils';
import AutomationPage from './AutomationPage';

vi.mock('@/components/shared/notify', () => ({ notify: vi.fn() }));

type Fake = ReturnType<typeof signInToFakeApi>;

function open(path: string, prepare?: (fake: Fake) => void) {
  const fake = signInToFakeApi();
  prepare?.(fake);
  const client = createTestQueryClient();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/automations/${path}`]}>
        <Link to="/posts">Posts</Link>
        <Routes>
          <Route path="/automations/new" element={<AutomationPage />} />
          <Route path="/automations/:id" element={<AutomationPage />} />
          <Route path="/automations" element={<p>The list</p>} />
          <Route path="/posts" element={<p>The posts</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
  const saved = () =>
    fake.sent.filter(({ method, url }) => method !== 'GET' && !url.endsWith('/preview'));
  return { ...fake, client, saved };
}
const times = () =>
  screen.getAllByLabelText('Time').map((field) => (field as HTMLInputElement).value);
function type(field: HTMLElement, value: string) {
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
}
const choose = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const ready = () => screen.findAllByLabelText('Images each time');

describe('AutomationPage', () => {
  const errors = vi.spyOn(console, 'error');
  beforeEach(() => void errors.mockImplementation(() => {}));
  afterEach(() => {
    vi.unstubAllGlobals();
    errors.mockReset();
  });

  it('makes a whole automation with one request', async () => {
    const { saved, data } = open('new');
    expect(times()).toEqual(['10:30', '15:30', '20:30']);
    press('1 a day');
    type(screen.getByLabelText('Time'), '1930');
    expect(times()).toEqual(['19:30']);
    type(screen.getByLabelText('Images each time'), '2');
    choose('Days', 'friday');
    choose('Which images', 'newest');
    press('Save and turn on');

    expect(await screen.findByText('The list')).toBeVisible();
    expect(vi.mocked(notify).mock.lastCall![0]).toMatch(
      /^Fridays is saved and on\. Next: .*19:30 GMT\+7$/
    );
    expect(saved()).toHaveLength(1);
    expect(saved()[0]).toMatchObject({
      method: 'POST',
      url: '/automations',
      body: {
        name: 'Fridays',
        on: true,
        schedule: [{ posts: 2, times: ['19:30'], days: ['friday'] }],
        takes: 'newest',
        savedPriceId: null,
      },
    });
    expect(data.automations).toHaveLength(4);
  });

  it('shows what will happen before anything is saved', async () => {
    const { sent, saved } = open('new');
    const section = screen.getByRole('region', { name: 'What will happen' });
    expect(within(section).getByText(/3 posts a day, at 10:30/)).toBeVisible();
    expect(await within(section).findByText(/Ready images/)).toHaveTextContent(
      /2 other automations take from the same images/
    );
    expect(within(section).getAllByRole('listitem')).toHaveLength(8);

    // The sentence follows at once, the server is asked after the last change
    const previews = () => sent.filter(({ url }) => url === '/automations/preview');
    const asked = previews().length;
    for (const time of ['0700', '0800', '0900']) {
      type(screen.getAllByLabelText('Time')[0], time);
    }
    expect(within(section).getByText(/at 09:00, 15:30 and 20:30/)).toBeVisible();
    await waitFor(() => expect(previews().length).toBeGreaterThan(asked));
    expect(
      previews()
        .slice(asked)
        .map(({ body }) => body.schedule[0].times[0])
    ).toEqual(['09:00']);
    expect(saved()).toHaveLength(0);
  });

  it('sends everything back as it was when nothing is changed', async () => {
    const { saved, data } = open('mira-a2', ({ data }) => {
      Object.assign(data.automations[1], {
        schedule: [
          { posts: 5, times: ['11:00'], days: ['friday'] },
          { posts: 1, everyMinutes: 5, days: [] },
        ],
        lateByUpTo: 15,
        fillIn: { tags: { value: ['forest'], replace: true } },
        always: { isMature: false },
      });
    });
    await ready();
    const before = structuredClone(data.automations[1]);
    // Going through the fields is no change, also where a new one could not have this value
    fireEvent.blur(screen.getByLabelText('Every'));
    press('Save');
    await screen.findByText('The list');
    const { schedule, audience, takes, lateByUpTo, privateOnly, fillIn, always, name } = before;
    expect(saved()[0].body).toEqual({
      ...{ schedule, audience, takes, lateByUpTo, privateOnly, fillIn, always, name },
      savedPriceId: null,
      on: true,
      version: before.version,
    });
  });

  it('never replaces what is being typed with news from the server (M5)', async () => {
    const { data, client } = open('mira-a1');
    await ready();
    type(screen.getAllByLabelText('Time')[0], '0900');
    Object.assign(data.automations[0], { takes: 'random', version: '2' });
    await act(() => client.refetchQueries({ queryKey: automationKeys.detail('mira-a1') }));
    expect(times()[0]).toBe('09:00');
    expect(screen.getByLabelText('Which images')).toHaveValue('oldest');
  });

  it('follows the server while nothing is changed', async () => {
    const { data, client } = open('mira-a1');
    await ready();
    Object.assign(data.automations[0], { takes: 'random', version: '2' });
    await act(() => client.refetchQueries({ queryKey: automationKeys.detail('mira-a1') }));
    await waitFor(() => expect(screen.getByLabelText('Which images')).toHaveValue('random'));
  });

  it.each([
    ['Load it', 'Elsewhere', ['12:00']],
    ['Save mine', 'Daily gallery', ['09:00', '15:30', '20:30']],
  ])('asks when somebody else saved meanwhile: %s', async (answer, name, expected) => {
    const { data } = open('mira-a1');
    await ready();
    type(screen.getAllByLabelText('Time')[0], '0900');
    Object.assign(data.automations[0], {
      name: 'Elsewhere',
      schedule: [{ posts: 1, times: ['12:00'], days: [] }],
      version: '2',
    });
    press('Save');
    expect(await screen.findByText(/Changed elsewhere/)).toBeVisible();
    expect(data.automations[0].name).toBe('Elsewhere');
    expect(times()[0]).toBe('09:00');

    press(answer);
    if (answer === 'Load it') await waitFor(() => expect(times()).toEqual(expected));
    else await screen.findByText('The list');
    const [current] = data.automations as AutomationRow[];
    expect(current.name).toBe(name);
    expect(current.schedule[0].times).toEqual(expected);
  });

  it('keeps every entry when saving fails, and marks the wrong field (M7, FL14)', async () => {
    const { api, saved } = open('new');
    type(screen.getAllByLabelText('Time')[1], '2561');
    expect(screen.getByText('Enter a time such as 19:30')).toBeVisible();
    press('Save and turn on');
    expect(saved()).toHaveLength(0);
    const wrong = screen.getAllByLabelText('Time')[1];
    expect(wrong).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(wrong).toHaveFocus());

    type(wrong, '1600');
    type(screen.getByLabelText('Name'), 'Mine');
    api.world.scenario = 'failing';
    press('Save and turn on');
    expect(await screen.findByText(/Something went wrong on the server/)).toBeVisible();
    expect(times()).toEqual(['10:30', '16:00', '20:30']);
    expect(screen.getByLabelText('Name')).toHaveValue('Mine');

    api.world.scenario = 'full';
    press('Save and turn on');
    expect(await screen.findByText('The list')).toBeVisible();
  });

  it('shows what only the server can refuse at its field', async () => {
    const { data } = open('new');
    choose('Who sees it', 'sale');
    press('Save');
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose a saved price');
    await waitFor(() => expect(screen.getByLabelText('Saved price')).toHaveLength(2));
    choose('Saved price', data.prices[0].id);
    const fetched = globalThis.fetch;
    vi.stubGlobal('fetch', async (address: string, init: RequestInit = {}) =>
      init.method === 'POST' && address === '/api/automations'
        ? new Response(
            JSON.stringify({
              message: 'This saved price was deleted',
              fields: { savedPriceId: 'This saved price was deleted' },
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          )
        : fetched(address, init)
    );
    press('Save');
    await waitFor(() =>
      expect(screen.getByLabelText('Saved price')).toHaveAttribute('aria-invalid', 'true')
    );
    expect(screen.getByText(/Adds a watermark, limits the size to 1920 px/)).toBeVisible();
  });

  it('asks for a tier, and says what subscribers need', async () => {
    const { saved } = open('new');
    choose('Who sees it', 'subscribers');
    expect(await screen.findByText(/Your browser helper is connected\./)).toBeVisible();
    press('Save');
    expect(await screen.findByText('Name a tier')).toBeVisible();
    fireEvent.click(await screen.findByLabelText('Tall'));
    // Two tiers, not one with a comma in its name
    type(screen.getByLabelText('Another tier'), ' Venti, Grande, tall ');
    press('Save');
    await screen.findByText('The list');
    expect(saved()[0].body).toMatchObject({
      name: '3 a day for Tall, Venti and Grande',
      on: false,
      audience: { type: 'subscribers', tiers: ['Tall', 'Venti', 'Grande'] },
    });
  });

  it('fills in values for subscribers too, and replaces only when asked', async () => {
    const { saved } = open('mira-a2');
    await ready();
    press(/^More text and tags/);
    press('Mature level');
    press('Size');
    fireEvent.click(screen.getAllByLabelText('Replace it even if the image has its own')[1]);
    choose('Comments', 'no');
    press('Save');
    await screen.findByText('The list');
    expect(saved()[0].body).toMatchObject({
      fillIn: {
        matureLevel: { value: 'moderate', replace: false },
        displaySize: { value: 8, replace: true },
      },
      always: { allowComments: false },
    });
  });

  it('can repeat after some hours, and have several lines', async () => {
    const { saved } = open('new');
    choose('How often', 'interval');
    type(screen.getByLabelText('Every'), '3');
    press(/^More text and tags/);
    press('Other times on other days');
    choose('Name', 'Mixed');
    press('Save');
    await screen.findByText('The list');
    expect(saved()[0].body.schedule).toEqual([
      { posts: 1, everyMinutes: 180, days: [] },
      { posts: 1, times: ['18:00'], days: ['saturday'] },
    ]);
  });

  it('removes a time, and keeps at least one day', async () => {
    open('new');
    press('Remove 15:30');
    expect(times()).toEqual(['10:30', '20:30']);
    press('Add a time');
    const added = screen.getAllByLabelText('Time')[2];
    expect(added).toHaveFocus();
    fireEvent.blur(added);
    expect(times()).toHaveLength(2);

    choose('Days', 'several');
    const monday = screen.getByLabelText('Monday');
    fireEvent.click(monday);
    expect(monday).toBeChecked();
  });

  it('turns on and off by itself, and keeps the unsaved changes', async () => {
    const { data, saved } = open('mira-a3');
    await ready();
    type(screen.getAllByLabelText('Time')[0], '0900');
    fireEvent.click(screen.getByRole('switch'));
    await waitFor(() => expect(screen.getByRole('switch')).toBeChecked());
    expect(data.automations[2].schedule[0].times![0]).toBe('10:30');
    expect(times()[0]).toBe('09:00');
    press('Save');
    await screen.findByText('The list');
    expect(saved()).toHaveLength(2);
    expect(data.automations[2]).toMatchObject({ on: true, notice: null });
    expect(data.automations[2].schedule[0].times![0]).toBe('09:00');
  });

  it('asks before changes get lost', async () => {
    open('new');
    type(screen.getAllByLabelText('Time')[0], '0900');
    fireEvent.click(screen.getByRole('link', { name: 'Posts' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Leave without saving?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stay here' }));
    expect(times()[0]).toBe('09:00');

    press('Cancel');
    fireEvent.click(await screen.findByRole('button', { name: 'Leave' }));
    expect(await screen.findByText('The list')).toBeVisible();
  });

  it('leaves at once when nothing was changed', async () => {
    open('new');
    fireEvent.click(screen.getByRole('link', { name: 'Posts' }));
    expect(await screen.findByText('The posts')).toBeVisible();
  });

  it('says that it was deleted', async () => {
    open('gone');
    expect(await screen.findByText('This automation was deleted')).toBeVisible();
  });

  it('can be opened without any times', async () => {
    open('mira-a3', ({ data }) => (data.automations[2].schedule = []));
    fireEvent.click(await screen.findByRole('button', { name: 'Add a time' }));
    expect(times()).toHaveLength(1);
  });
});
