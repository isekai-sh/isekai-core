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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import type { PostRow } from '@isekai/shared/api';
import { Toaster } from '@/components/ui/toaster';
import { FIXTURE_NOW, aPostDetail, toRow } from '@/fixtures/rows';
import { closePosts } from '@/test-helpers/posts-app';
import { signInToFakeApi } from '@/test-helpers/fake-api';
import { render, screen, waitFor } from '@/test-helpers/test-utils';
import { ScheduleWindow } from './ScheduleWindow';

/** Jakarta is 7 hours ahead. The browser of the tests is in Los Angeles. */
const wib = (day: number, time: string) =>
  new Date(`2027-01-${String(day).padStart(2, '0')}T${time}:00+07:00`).toISOString();

describe('ScheduleWindow', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(FIXTURE_NOW); // Fri 1 Jan, 18:00 GMT+7
  });
  afterEach(closePosts);

  function open(
    count: number,
    { mode = 'schedule' as 'schedule' | 'change', at = '', taken = [] as string[] } = {}
  ) {
    const fake = signInToFakeApi('empty');
    const posts = Array.from({ length: count }, (_, index) =>
      aPostDetail({
        id: `p${index}`,
        title: `Post ${index}`,
        ...(at ? { state: 'scheduled', goesOutAt: at, goesOutBy: at } : {}),
      })
    );
    fake.data.posts.push(...posts);
    for (const goesOutAt of taken) {
      fake.data.posts.push(
        aPostDetail({ id: goesOutAt, state: 'scheduled', goesOutAt, goesOutBy: goesOutAt })
      );
    }
    const onClose = vi.fn();
    const onDone = vi.fn();
    const rows: PostRow[] = posts.map(toRow);
    const show = () =>
      render(
        <>
          <ScheduleWindow posts={rows} mode={mode} onClose={onClose} onDone={onDone} />
          <Toaster />
        </>
      );
    const view = show();
    const sent = () =>
      fake.sent.filter(({ url }) => url === '/posts/schedule').map(({ body }) => body.items);
    return { ...fake, view, show, onClose, onDone, sent, user: userEvent.setup() };
  }
  const time = (name = 'Time') => screen.getByRole('textbox', { name });
  async function type(user: ReturnType<typeof userEvent.setup>, field: HTMLElement, text: string) {
    await user.clear(field);
    await user.type(field, text);
  }
  const submit = () => screen.getByRole('button', { name: /^(Schedule|Change time)/ });

  it('keeps the exact typed minute, in server time in any browser (FL1)', async () => {
    const { user, sent, onClose } = open(1);
    expect(screen.getByRole('dialog')).toHaveTextContent('Times in GMT+7');
    await type(user, time(), '1937');
    expect(sent()).toEqual([]);
    await user.click(submit());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sent()).toEqual([[{ id: 'p0', at: wib(1, '19:37') }]]);
    expect(await screen.findByText('Post 0 goes out Fri 1 Jan, 19:37 GMT+7')).toBeInTheDocument();
  });

  it('takes the day from the calendar, also past midnight UTC', async () => {
    const { user, sent } = open(1);
    await user.click(screen.getByRole('button', { name: 'Day: Fri 1 Jan 2027' }));
    await user.click(await screen.findByRole('button', { name: /January 5th, 2027/ }));
    await type(user, time(), '0:15');
    await user.click(submit());
    await waitFor(() => expect(sent()).toEqual([[{ id: 'p0', at: wib(5, '00:15') }]]));
  });

  it('refuses a time in the past and what is no time', async () => {
    const { user } = open(1);
    await type(user, time(), '17:59');
    expect(screen.getByRole('alert')).toHaveTextContent('This time has passed');
    expect(submit()).toBeDisabled();
    await type(user, time(), '25:00');
    expect(screen.getByRole('alert')).toHaveTextContent('Enter the time like 19:30');
    // The next minute is fine: there is no minimum for people
    await type(user, time(), '18:01');
    expect(submit()).toBeEnabled();
  });

  it('starts with the time a post has, and does not call it taken', async () => {
    const { user, sent } = open(1, { mode: 'change', at: wib(3, '21:42') });
    expect(screen.getByRole('button', { name: 'Day: Sun 3 Jan 2027' })).toBeInTheDocument();
    expect(time()).toHaveValue('21:42');
    await waitFor(() => expect(submit()).toBeEnabled());
    expect(screen.queryByText(/Another post/)).not.toBeInTheDocument();
    await type(user, time(), '2143');
    await user.click(submit());
    await waitFor(() => expect(sent()).toEqual([[{ id: 'p0', at: wib(3, '21:43') }]]));
  });

  it('has the time focused on a wide screen, so typing changes it at once', () => {
    const narrow = window.matchMedia;
    window.matchMedia = (query) => ({ ...narrow(query), matches: true });
    open(1, { mode: 'change', at: wib(3, '21:42') });
    expect(time()).toHaveFocus();
    window.matchMedia = narrow;
  });

  it('shows which post is first, and turns the order around', async () => {
    const { user, sent } = open(2);
    const first = () => screen.getByText('First:', { exact: false });
    expect(first()).toHaveTextContent(/First: Tomorrow 10:30, Post 0.*, Post 1$/);
    await user.click(screen.getByRole('button', { name: 'Turn the order around' }));
    expect(first()).toHaveTextContent(/First: Tomorrow 10:30, Post 1.*, Post 0$/);
    await user.click(submit());
    await waitFor(() =>
      expect(sent()[0].map(({ id }: { id: string }) => id)).toEqual(['p1', 'p0'])
    );
  });

  it('spreads posts over the days and names the first and the last', async () => {
    const { user, sent } = open(4);
    const perDay = screen.getByRole('textbox', { name: 'Posts a day' });
    expect(perDay).toHaveValue('3');
    expect(screen.getByText('Tomorrow 10:30')).toBeInTheDocument();
    expect(screen.getByText('Sun 3 Jan 10:30')).toBeInTheDocument();

    await type(user, perDay, '2');
    await user.click(screen.getByRole('button', { name: 'Sunday' }));
    await type(user, time('Time 1'), '9');
    expect(screen.getByText('Mon 4 Jan 19:15')).toBeInTheDocument();
    await waitFor(() => expect(submit()).toBeEnabled());
    await user.click(submit());
    await waitFor(() =>
      expect(sent()[0].map(({ at }: { at: string }) => at)).toEqual([
        wib(2, '09:00'),
        wib(2, '19:15'),
        wib(4, '09:00'),
        wib(4, '19:15'),
      ])
    );
  });

  it('skips times that have a post, unless told otherwise', async () => {
    const { user, sent } = open(2, { taken: [wib(2, '10:30')] });
    expect(await screen.findByText('1 of these times already has a post.')).toBeInTheDocument();
    expect(screen.getByText('Tomorrow 15:30')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Skip them, last Tomorrow 20:30' })).toBeChecked();

    await user.click(screen.getByRole('radio', { name: /^Use them anyway/ }));
    await user.click(submit());
    await waitFor(() => expect(sent()[0][0].at).toBe(wib(2, '10:30')));
  });

  it('does not move everything by weeks when each day is taken by an automation', async () => {
    const days = Array.from({ length: 30 }, (_, index) => index + 2);
    open(2, {
      taken: days.flatMap((day) => ['10:30', '15:30', '20:30'].map((clock) => wib(day, clock))),
    });
    expect(await screen.findByRole('radio', { name: /^Use them anyway/ })).toBeChecked();
    expect(screen.getByText('Tomorrow 10:30')).toBeInTheDocument();
  });

  it('remembers the last choice of this account', async () => {
    const { user, view, show, onClose } = open(2);
    await type(user, screen.getByRole('textbox', { name: 'Posts a day' }), '1');
    await waitFor(() => expect(submit()).toBeEnabled());
    await user.click(submit());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    view.unmount();
    show();
    expect(screen.getByRole('textbox', { name: 'Posts a day' })).toHaveValue('1');
    expect(time('Time 1')).toHaveValue('15:30');
  });

  it('stays open with the reasons when some are refused (H1)', async () => {
    const { data, user, onDone, onClose } = open(3);
    data.posts[1].state = 'published';
    await waitFor(() => expect(submit()).toBeEnabled());
    await user.click(submit());
    const reason = await screen.findByText(/It cannot be scheduled now/);
    expect(reason.closest('li')).toHaveTextContent('Post 1');
    expect(screen.getByText('2 of them have their time now.')).toBeInTheDocument();
    expect(onDone.mock.calls[0][0].refused).toMatchObject([{ id: 'p1' }]);
    expect(onClose).not.toHaveBeenCalled();
  });
});
