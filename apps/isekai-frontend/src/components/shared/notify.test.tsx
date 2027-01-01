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
import { act, fireEvent, render, renderHook, screen, waitFor } from '@/test-helpers/test-utils';
import { Toaster } from '@/components/ui/toaster';
import { useToast } from '@/hooks/use-toast';
import { notify } from './notify';

const say = (...args: Parameters<typeof notify>) => act(() => notify(...args));

describe('a message', () => {
  // The messages outlive a test
  afterEach(() => {
    const { result } = renderHook(() => useToast());
    act(() => result.current.dismiss());
  });

  it('shows several at once, the newest last', () => {
    render(<Toaster />);
    say('First one');
    say('Second one', { link: { to: '/posts/ready', label: 'Show' } });
    const [first, second] = [screen.getByText('First one'), screen.getByText('Second one')];
    expect(first.compareDocumentPosition(second)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getByRole('link', { name: 'Show' })).toHaveAttribute('href', '/posts/ready');
  });

  it('is undone once, by the button or Z', async () => {
    const undo = vi.fn().mockResolvedValue(undefined);
    render(<Toaster />);
    say('3 posts rejected', { undo });

    fireEvent.keyDown(document.body, { key: 'z' });
    fireEvent.keyDown(document.body, { key: 'z' });

    expect(undo).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByText('3 posts rejected')).not.toBeInTheDocument());
  });

  it('is not undone while typing, with a modifier or by a key that is held', () => {
    const undo = vi.fn().mockResolvedValue(undefined);
    render(
      <>
        <input aria-label="Title" />
        <Toaster />
      </>
    );
    say('1 post kept', { undo });
    fireEvent.keyDown(screen.getByLabelText('Title'), { key: 'z' });
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    fireEvent.keyDown(document.body, { key: 'z', repeat: true });
    expect(undo).not.toHaveBeenCalled();
  });

  it('says so when the undo fails', async () => {
    render(<Toaster />);
    say('1 post kept', { undo: () => Promise.reject(new Error('The server is down')) });
    fireEvent.click(screen.getByRole('button', { name: /^Undo/ }));
    expect(await screen.findByText('The server is down')).toBeInTheDocument();
  });
});
