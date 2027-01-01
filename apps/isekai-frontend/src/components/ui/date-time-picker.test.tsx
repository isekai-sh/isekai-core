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
import { fireEvent, render, screen } from '@/test-helpers/test-utils';
import { setServerTimeZone } from '@/lib/timezone';
import { DateTimePicker } from './date-time-picker';

describe('DateTimePicker, in a browser in another zone than the server', () => {
  const setDate = vi.fn();
  const picked = () => setDate.mock.lastCall?.[0]?.toISOString();
  const openCalendar = () => fireEvent.click(screen.getByRole('button'));
  const chooseDay = (day: string) =>
    fireEvent.click(
      document.querySelector(`[data-day="${day}"] button, button[data-day="${day}"]`)!
    );

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-01T18:10:00Z')); // 2 January, 01:10 in Jakarta
    setServerTimeZone('Asia/Jakarta');
    setDate.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    setServerTimeZone('UTC');
  });

  it('shows a time as the server does', () => {
    render(<DateTimePicker date={new Date('2027-01-02T17:30:00Z')} setDate={setDate} />);
    expect(screen.getByText('Sun 3 Jan')).toBeInTheDocument();
    expect(screen.getAllByRole('combobox').map((select) => select.textContent)).toEqual([
      '00',
      '30',
    ]);
    expect(screen.getByText('WIB')).toBeInTheDocument();
  });

  it('takes the day and hour as server time', () => {
    render(<DateTimePicker setDate={setDate} />);
    openCalendar();
    expect(screen.getByText(/server time \(WIB\)/)).toBeInTheDocument();
    chooseDay('1/5/2027');
    expect(picked()).toBe('2027-01-05T05:00:00.000Z'); // 12:00 WIB
  });

  it('starts at the day it is on the server, and moves a time that is too early', () => {
    render(<DateTimePicker date={new Date('2027-01-02T18:00:00Z')} setDate={setDate} />);
    openCalendar();
    chooseDay('1/1/2027');
    expect(setDate).not.toHaveBeenCalled();
    chooseDay('1/2/2027'); // 01:00 on 2 January has passed
    expect(picked()).toBe('2027-01-01T19:15:00.000Z'); // An hour from now, at the next quarter
  });
});
