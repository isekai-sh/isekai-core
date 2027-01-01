/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { Toaster } from '@/components/ui/toaster';
import { someComingUp } from '@/fixtures/rows';
import { signInToFakeApi } from '@/test-helpers/fake-api';
import { expectReasonAndRetry, renderAt, startOutage } from '@/test-helpers/outage';
import { screen, waitFor, within } from '@/test-helpers/test-utils';
import ComingUpPage from './ComingUpPage';

afterEach(() => vi.unstubAllGlobals());

const open = () =>
  renderAt(
    '/posts/coming',
    '/posts/coming',
    <>
      <ComingUpPage />
      <Toaster />
    </>
  );
const actionsOf = async (title: string, action: string) => {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: `More for ${title}` }));
  await user.click(await screen.findByRole('menuitem', { name: action }));
};

/** The fake account with only the next posts of a person, so that titles are unique. */
function start(scenario: Parameters<typeof signInToFakeApi>[0] = 'full') {
  const fake = signInToFakeApi(scenario);
  const next = fake.data.posts
    .filter(({ state }) => state === 'scheduled')
    .sort((a, b) => a.goesOutAt!.localeCompare(b.goesOutAt!))[0];
  next.title = 'The next one';
  return { ...fake, next };
}

describe('Coming up', () => {
  it('shows days with posts and planned runs, and how long Ready lasts', async () => {
    start();
    open();
    expect(await screen.findByText('The next one')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /^Tomorrow/ })).toBeInTheDocument();
    expect(screen.getByText(/^Ready images last/)).toHaveTextContent(/167 left, about 3 a day/);
    expect(screen.getAllByText('likely').length).toBeGreaterThan(0);
  });

  it('loads 14 more days, and keeps the shown ones if that fails', async () => {
    const { sent, api } = start();
    open();
    const more = await screen.findByRole('button', { name: 'Show 14 more days' });
    const handle = api.handle;
    api.handle = (request) =>
      request.url.includes('from=')
        ? { status: 503, body: { message: 'The server is down' }, delayMs: 0 }
        : handle(request);
    await userEvent.click(more);
    expect(await screen.findByText('More days could not be loaded')).toBeInTheDocument();
    expect(screen.getByText('The next one')).toBeInTheDocument();

    api.handle = handle;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() =>
      expect(screen.queryByText('More days could not be loaded')).not.toBeInTheDocument()
    );
    const asked = sent.filter(({ url }) => url.includes('from='));
    expect(asked.at(-1)!.url).toMatch(/from=\d{4}-\d\d-\d\d&days=14|days=14&from=/);
  });

  it('unschedules at once, and Undo gives the same time back', async () => {
    const { next } = start();
    const at = next.goesOutAt;
    open();
    await actionsOf('The next one', 'Unschedule');
    // It may be there again as the likely image of an automation
    const menu = { name: 'More for The next one' };
    await waitFor(() => expect(screen.queryByRole('button', menu)).not.toBeInTheDocument());
    expect(next.state).toBe('ready');

    await userEvent.click(await screen.findByRole('button', { name: /^Undo/ }));
    expect(await screen.findByRole('button', menu)).toBeInTheDocument();
    expect([next.state, next.goesOutAt]).toEqual(['scheduled', at]);
  });

  it('publishes only after a question that names the account', async () => {
    const { next, sent } = start();
    open();
    await actionsOf('The next one', 'Publish now');
    const question = await screen.findByRole('alertdialog');
    expect(question).toHaveTextContent('Publish "The next one" now?');
    expect(sent.filter(({ url }) => url.includes('publish'))).toEqual([]);

    await userEvent.click(within(question).getByRole('button', { name: 'Publish to mira' }));
    await waitFor(() => expect(next.state).not.toBe('scheduled'));
    expect(sent.find(({ url }) => url.includes('publish'))!.body.ids).toEqual([next.id]);
  });

  it('selects posts, not runs, and acts on the selection', async () => {
    const { data } = start();
    open();
    const boxes = await screen.findAllByRole('checkbox');
    await userEvent.click(boxes[0]);
    await userEvent.click(boxes[1]);
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    const before = data.posts.filter(({ state }) => state === 'scheduled').length;
    await userEvent.click(screen.getByRole('button', { name: 'Unschedule' }));
    await waitFor(() => expect(screen.queryByText('2 selected')).not.toBeInTheDocument());
    expect(data.posts.filter(({ state }) => state === 'scheduled')).toHaveLength(before - 2);
  });

  it('pauses, says what that does first, and then when posts go out', async () => {
    const { data } = start();
    open();
    await userEvent.click(await screen.findByRole('button', { name: 'Pause posting' }));
    const dialog = await screen.findByRole('dialog', { name: 'Pause posting from mira' });
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Until I resume' }));
    expect(await within(dialog).findByText(/^Nothing goes out from mira/)).toBeInTheDocument();
    expect(data.pausedSince).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Pause posting' }));

    expect(await screen.findByRole('button', { name: 'Change the pause' })).toBeInTheDocument();
    expect(data.pausedSince).not.toBeNull();
    expect((await screen.findAllByText('Waits until you resume posting.')).length).toBeGreaterThan(
      0
    );
    expect(screen.getByText(/^Automations skip their times until you resume/)).toBeVisible();
  });

  it('shows the reason and Retry when it cannot be loaded, not an empty page', async () => {
    const outage = startOutage(someComingUp({ items: [], waitingForHelper: [], lasts: null }));
    renderAt('/', '/', <ComingUpPage />);
    await expectReasonAndRetry(
      outage,
      'Coming up could not be loaded',
      /^(Nothing is planned|Nothing goes out in the next)/
    );
  });

  it('offers the two ways to plan something when nothing is planned', async () => {
    signInToFakeApi('empty');
    open();
    expect(await screen.findByText('Nothing is planned.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Schedule posts' })).toHaveAttribute(
      'href',
      '/posts/ready'
    );
    expect(screen.getByRole('link', { name: 'New automation' })).toHaveAttribute(
      'href',
      '/automations/new'
    );
  });

  it('names the browser helper that subscriber posts wait for', async () => {
    const { next } = start();
    Object.assign(next, { state: 'waiting_helper', audience: { tiers: ['Tall'] } });
    open();
    const waiting = await screen.findByRole('region', { name: /^Waiting for your browser helper/ });
    expect(waiting).toHaveTextContent('The next one');
    expect(waiting).toHaveTextContent('For subscribers of Tall');
  });
});
