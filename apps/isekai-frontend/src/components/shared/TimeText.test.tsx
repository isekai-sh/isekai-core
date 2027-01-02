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
import { useState } from 'react';
import { FIXTURE_NOW, FIXTURE_TIME_ZONE, inDays, inMinutes } from '@/fixtures/rows';
import { setServerTimeZone } from '@/lib/timezone';
import { act, render, screen } from '@/test-helpers/test-utils';
import { DayField } from './DayField';
import { TimeField } from './TimeField';
import { TimeText } from './TimeText';

beforeEach(() => setServerTimeZone(FIXTURE_TIME_ZONE));
afterEach(() => {
  vi.useRealTimers();
  setServerTimeZone('UTC');
});

describe('TimeText', () => {
  beforeEach(() => void vi.useFakeTimers({ now: FIXTURE_NOW }));

  it.each([
    [{ at: inMinutes(90) }, 'Today 19:30'],
    [{ at: inMinutes(90), isInText: true }, 'today 19:30'],
    // 00:30 there, still today in UTC and in the browser
    [{ at: inMinutes(390) }, 'Tomorrow 00:30'],
    [{ at: inDays(4) }, 'Tue 5 Jan 18:00'],
    [{ at: inDays(-3) }, 'Tue 29 Dec 2026 18:00'],
    [{ at: inMinutes(90), form: 'clock', lateByUpTo: 5 }, '19:30-19:35'],
    [{ at: inMinutes(90), form: 'full' }, 'Fri 1 Jan, 19:30 GMT+7'],
    [{ at: inMinutes(90), relative: true }, 'Today 19:30in 2 h'],
    [{ at: inMinutes(-3), relative: true }, 'Today 17:573 min ago'],
  ] as const)('%o', (props, text) => {
    const { container } = render(<TimeText {...props} />);
    expect(container).toHaveTextContent(new RegExp(`^${text.replace('+', '\\+')}$`));
    expect(container.querySelector('time')!.title).toMatch(/ GMT\+7$/);
  });

  it('stays true while the page is open', () => {
    render(<TimeText at={inMinutes(3)} relative />);
    expect(screen.getByText('in 3 min')).toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(2 * 60_000));
    expect(screen.getByText('in 1 min')).toBeInTheDocument();
  });
});

describe('TimeField', () => {
  function Field({ onChange }: { onChange(value: string | null): void }) {
    const [value, setValue] = useState<string | null>('09:00');
    return (
      <TimeField
        label="Time"
        value={value}
        onChange={(next) => {
          setValue(next);
          onChange(next);
        }}
      />
    );
  }

  it('takes 1930 and shows 19:30, without AM or PM', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Field onChange={onChange} />);
    const field = screen.getByLabelText('Time');
    expect(field).toHaveValue('09:00');
    // A click marks it, so typing replaces it
    await user.click(field);
    await user.keyboard('1930');
    expect(onChange).toHaveBeenLastCalledWith('19:30');
    await user.tab();
    expect(field).toHaveValue('19:30');
  });

  it('keeps what is no time, says so, and gives no time', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Field onChange={onChange} />);
    const field = screen.getByLabelText('Time');
    await user.clear(field);
    await user.keyboard('2575');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.tab();
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(field).toHaveValue('2575');
    expect(screen.getByRole('alert')).toHaveTextContent('Like 19:30');
  });
});

describe('DayField', () => {
  it('names the day, with its year, instead of numbers', () => {
    render(<DayField label="Day" value="2027-01-02" onChange={vi.fn()} />);
    expect(screen.getByRole('button')).toHaveTextContent(/^Sat 2 Jan 2027$/);
  });
});
