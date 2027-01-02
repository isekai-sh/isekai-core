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
import type { Home, NeedsYou } from '@isekai/shared/api';
import { Toaster } from '@/components/ui/toaster';
import { aHome, inMinutes } from '@/fixtures/rows';
import type { Scenario } from '@/fixtures/world';
import { signInToFakeApi } from '@/test-helpers/fake-api';
import { expectReasonAndRetry, renderAt, startOutage } from '@/test-helpers/outage';
import { render, screen, waitFor, within } from '@/test-helpers/test-utils';
import HomePage from './HomePage';

afterEach(() => vi.unstubAllGlobals());

const open = (home?: Partial<Home>, scenario?: Scenario) => {
  const fake = signInToFakeApi(scenario);
  if (home) {
    const { handle } = fake.api;
    fake.api.handle = (request) =>
      request.url === '/home' ? { status: 200, body: aHome(home), delayMs: 0 } : handle(request);
  }
  render(
    <>
      <HomePage />
      <Toaster />
    </>
  );
  return fake;
};
const block = (title: string | RegExp) => screen.findByRole('region', { name: title });

describe('Home', () => {
  it('shows what needs you, what is next and what went out', async () => {
    open();
    const needs = await block('Needs you');
    expect(needs).toHaveTextContent('3 posts failed');
    expect(needs).not.toHaveTextContent('images to review');
    const numbers = screen.getByRole('list', { name: 'At a glance' });
    await waitFor(() => expect(numbers).toHaveTextContent('To review180'));
    expect(numbers).toHaveTextContent(/Last until .*, 3 a day/);
    expect(await block('Coming up')).toBeInTheDocument();
    expect(await block('Last 7 days')).toHaveTextContent(/\d+ posts went out, \d+ a day/);
    expect(await block('Your other accounts')).toHaveTextContent('kenji');
    expect(await block(/^Went out in the last 24 hours: \d+$/)).toBeInTheDocument();
  });

  it('says at the top what goes out next, above a long list of problems', async () => {
    open();
    const next = await screen.findByText('Next to go out');
    const needs = await block('Needs you');
    expect(next.compareDocumentPosition(needs)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(next.closest('a')).toHaveTextContent(/\d\d:\d\d(in|now)/);
  });

  it('says so when nothing needs you', async () => {
    open({ needsYou: [] });
    const needs = await block('Needs you');
    expect(needs).toHaveTextContent('Nothing needs you.');
    expect(within(needs).getByRole('button', { name: 'Add images' })).toBeInTheDocument();
  });

  it('shows the reason and Retry when it cannot be loaded, never an empty account', async () => {
    const outage = startOutage(aHome());
    renderAt('/', '/', <HomePage />);
    await expectReasonAndRetry(outage, 'Home could not be loaded', /^Nothing needs you/);
  });

  it.each([
    [
      'comingUp',
      { comingUp: null, lasts: null, missing: ['comingUp', 'lasts'] },
      'Coming up could not be loaded',
    ],
    ['week', { week: null, missing: ['week'] }, 'The last 7 days could not be loaded'],
    ['wentOut', { wentOut: null, missing: ['wentOut'] }, 'What went out could not be loaded'],
    ['needsYou', { missing: ['needsYou'] }, 'What needs you could not be loaded'],
  ] as const)('shows the rest when %s is missing', async (part, home, title) => {
    open({ ...home, missing: [...home.missing] });
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
    // Not that all is fine, as that is not known
    expect(screen.queryAllByText('Nothing needs you.')).toHaveLength(part === 'needsYou' ? 0 : 1);
    expect(screen.queryAllByText('Nothing is planned.')).toHaveLength(0);
    expect(screen.queryAllByText('Moonlit Lantern')).not.toHaveLength(part === 'comingUp' ? 1 : 0);
  });

  it('names a silent ComfyUI and a paused generator, with the way to them', async () => {
    open({
      needsYou: [
        {
          type: 'generator_paused',
          id: 'g',
          name: 'Nightly',
          reason: 'It failed 5 times in a row.',
        },
        { type: 'comfy_silent', id: 'c', name: 'Studio', since: inMinutes(-60) },
      ],
    });
    expect(await screen.findByText('Nightly makes no images')).toBeInTheDocument();
    expect(screen.getByText('Paused: It failed 5 times in a row.')).toBeInTheDocument();
    expect(screen.getByText('Studio does not answer')).toBeInTheDocument();
    for (const link of screen.getAllByRole('link', { name: 'See' })) {
      expect(link).toHaveAttribute('href', '/generate');
    }
  });

  it('shows three of a kind, and where the others are', async () => {
    const paused = [1, 2, 3, 4, 5].map(
      (id): NeedsYou => ({ type: 'generator_paused', id: `${id}`, name: `G${id}`, reason: 'x' })
    );
    open({ needsYou: paused });
    expect(await screen.findByText('G3 makes no images')).toBeInTheDocument();
    expect(screen.queryByText('G4 makes no images')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'and 2 more' })).toHaveAttribute('href', '/generate');
  });

  it('starts a new account with the first steps, also without a connection', async () => {
    const { data } = open(undefined, 'new');
    data.account.needsReconnect = true;
    expect(
      await screen.findByText('Add images, approve the good ones, choose when they go out.')
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Send them from ComfyUI' })).toHaveAttribute(
      'href',
      '/settings/connections'
    );
    expect(screen.queryByText('Needs you')).not.toBeInTheDocument();
  });

  it('does not say that nothing is planned while posting is paused', async () => {
    const [, run] = aHome().comingUp!;
    open({
      comingUp: [
        { ...run, blocked: { reason: 'paused', text: 'Paused', fix: 'resume' } } as typeof run,
      ],
    });
    expect(await screen.findByText('Nothing goes out while posting is paused.')).toBeVisible();
  });
});

describe('what needs you', () => {
  it('retries all posts that failed for one cause', async () => {
    const { data, sent } = open();
    await userEvent.click(await screen.findByRole('button', { name: 'Retry all' }));
    await waitFor(() => expect(screen.queryByText('3 posts failed')).not.toBeInTheDocument());
    expect(
      sent.filter(({ url }) => url.includes('retry') || url.includes('publish'))[0].body.ids
    ).toHaveLength(3);
    expect(
      data.posts.filter(({ problem, state }) => state === 'failed' && problem?.fix === 'retry')
    ).toEqual([]);
  });

  it('publishes for an agent only after a question that names the account', async () => {
    const { data } = open();
    await userEvent.click(await screen.findByRole('button', { name: 'Publish to mira' }));
    expect(data.requests.filter(({ state }) => state === 'waiting')).toHaveLength(1);
    const question = await screen.findByRole('alertdialog');
    await userEvent.click(within(question).getByRole('button', { name: 'Publish to mira' }));
    await waitFor(() => expect(screen.queryByText(/wants to publish/)).not.toBeInTheDocument());
    expect(data.requests.filter(({ state }) => state === 'waiting')).toHaveLength(0);
  });

  it('refuses an agent without a question', async () => {
    const { data } = open();
    await userEvent.click(await screen.findByRole('button', { name: 'Refuse' }));
    expect(await screen.findByText(/^Refused\./)).toBeInTheDocument();
    expect(data.requests.some(({ state }) => state === 'refused')).toBe(true);
  });

  it('offers nothing that a pause forbids, and says why', async () => {
    open(undefined, 'paused');
    expect(await screen.findByText(/DeviantArt was down\. Posting is paused/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry all' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Publish to mira' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Refuse' })).toBeEnabled();
  });

  it('asks about a post that may be live instead of sending it again', async () => {
    open();
    expect(await screen.findByText(/may already be live$/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });
});
