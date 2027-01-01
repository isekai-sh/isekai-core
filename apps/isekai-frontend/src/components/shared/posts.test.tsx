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
import { aPost, aScheduledPost, FIXTURE_NOW } from '@/fixtures/rows';
import { signInToFakeApi } from '@/test-helpers/fake-api';
import { act, fireEvent, render, screen } from '@/test-helpers/test-utils';
import { PostCard } from './PostCard';
import { PostPicture } from './PostPicture';
import { PostRowView } from './PostRowView';
import { SelectionBar } from './SelectionBar';

const onOpen = vi.fn();
const onToggle = vi.fn();
beforeEach(() => {
  onOpen.mockClear();
  onToggle.mockClear();
  signInToFakeApi();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe.each([
  ['tile', PostCard],
  ['row', PostRowView],
])('a post as a %s', (_, Post) => {
  const open = () => screen.getByRole('button', { name: /^Moonlit Lantern/ });

  it('opens without changing the selection, and selects without opening (FL5)', async () => {
    const user = userEvent.setup();
    render(<Post post={aPost()} onOpen={onOpen} onToggle={onToggle} />);
    await user.click(open());
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onToggle).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Moonlit Lantern' }), {
      shiftKey: true,
    });
    expect(onToggle).toHaveBeenCalledWith({ shiftKey: true });
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('says when it goes out', () => {
    vi.useFakeTimers({ now: FIXTURE_NOW });
    render(<Post post={aScheduledPost()} onOpen={onOpen} />);
    expect(open()).toHaveAccessibleName(/goes out today 19:30/i);
  });

  it('is selected by a long press, and then by a tap', () => {
    vi.useFakeTimers();
    const ui = (count: number) => (
      <>
        <Post post={aPost()} onOpen={onOpen} onToggle={onToggle} selected={count > 0} />
        <SelectionBar count={count} onClear={() => {}} actions={[]} />
      </>
    );
    const { rerender } = render(ui(0));
    const touch = (ms: number) => {
      // jsdom has no PointerEvent
      const down = new MouseEvent('pointerdown', { bubbles: true });
      fireEvent(open(), Object.assign(down, { pointerType: 'touch' }));
      act(() => vi.advanceTimersByTime(ms));
      fireEvent.pointerUp(open());
      fireEvent.click(open());
    };

    touch(50);
    expect([onOpen.mock.calls.length, onToggle.mock.calls.length]).toEqual([1, 0]);
    touch(600);
    expect([onOpen.mock.calls.length, onToggle.mock.calls.length]).toEqual([1, 1]);
    rerender(ui(1));
    touch(50);
    expect([onOpen.mock.calls.length, onToggle.mock.calls.length]).toEqual([1, 2]);
    rerender(ui(0));
    touch(50);
    expect([onOpen.mock.calls.length, onToggle.mock.calls.length]).toEqual([2, 2]);
  });
});

describe('a Ready post', () => {
  it('names the automations that can take it', async () => {
    render(<PostRowView post={aPost()} onOpen={onOpen} />);
    // Not "only when you schedule it" before that is known
    expect(screen.getByText('Ready')).toBeInTheDocument();
    expect(
      await screen.findByText('Ready. Daily gallery or Friday for Tall can take it at any time.')
    ).toBeInTheDocument();
  });
});

describe('PostPicture', () => {
  it('shows initials for a picture that is missing or broken', () => {
    const { container, rerender } = render(
      <PostPicture post={{ title: '(ember) the ridge', picture: null }} />
    );
    expect(container).toHaveTextContent('ET');
    rerender(<PostPicture post={{ title: 'Moonlit Lantern', picture: 'https://x.test/1.webp' }} />);
    fireEvent.error(container.querySelector('img')!);
    expect(container).toHaveTextContent('ML');
  });
});

describe('SelectionBar', () => {
  const actions = ['Schedule', 'Tags', 'Folder', 'Publish now'].map((label) => ({
    label,
    onClick: vi.fn(),
  }));

  it('is there only with a selection, and offers the rest of the list', async () => {
    const onSelectAll = vi.fn();
    const props = { total: 1462, onSelectAll, onClear: vi.fn(), actions };
    const { rerender } = render(<SelectionBar count={0} {...props} />);
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument();
    rerender(<SelectionBar count={3} {...props} />);
    expect(screen.getByText('3 selected')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Select all 1,462' }));
    expect(onSelectAll).toHaveBeenCalled();
    expect(screen.queryByText('Publish now')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'More for the selection' }));
    expect(await screen.findByRole('menuitem', { name: 'Publish now' })).toBeInTheDocument();
  });

  it('says in text why a button is off', () => {
    const off = { ...actions[0], disabledReason: 'Posting is paused.' };
    render(<SelectionBar count={1} onClear={() => {}} actions={[off]} />);
    expect(screen.getByRole('button', { name: 'Schedule' })).toBeDisabled();
    expect(screen.getByText('Posting is paused.')).toBeVisible();
  });
});
