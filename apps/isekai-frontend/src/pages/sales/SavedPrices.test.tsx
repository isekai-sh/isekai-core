/*
 * Copyright (C) 2027 Isekai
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

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@/test-helpers/test-utils';
import userEvent from '@testing-library/user-event';
import { Templates } from './Templates';
import { pricePresets, type PricePreset } from '@/lib/api';

vi.mock('@/lib/api', () => ({
  templates: { list: vi.fn() },
  pricePresets: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

describe('Templates: price presets', () => {
  const createMockPreset = (id: string, overrides?: Partial<PricePreset>): PricePreset =>
    ({
      id,
      name: `Preset ${id}`,
      price: 5000,
      currency: 'USD',
      isDefault: false,
      sortOrder: 0,
      ...overrides,
    }) as PricePreset;

  const renderPresets = async (presets: PricePreset[]) => {
    vi.mocked(pricePresets.list).mockResolvedValue({ presets } as any);
    const user = userEvent.setup();
    render(<Templates />);
    await screen.findByText(presets[0]?.name ?? 'No price presets yet');
    return user;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    window.history.pushState({}, '', '/templates?tab=prices');
  });

  it('should list the presets', async () => {
    await renderPresets([createMockPreset('1'), createMockPreset('2')]);

    expect(screen.getByText('Preset 2')).toBeInTheDocument();
  });

  it('should open the create preset dialog', async () => {
    const user = await renderPresets([]);

    await user.click(screen.getByRole('button', { name: 'Create Preset' }));

    expect(await screen.findByRole('dialog')).toHaveTextContent('Create Price Preset');
  });

  it('should display a fixed price preset', async () => {
    await renderPresets([createMockPreset('1')]);

    expect(screen.getByText('$50.00')).toBeInTheDocument();
  });

  it('should display a random range preset', async () => {
    await renderPresets([createMockPreset('1', { minPrice: 3000, maxPrice: 10000 })]);

    expect(screen.getByText('(Random)').parentElement).toHaveTextContent('$30.00 - $100.00');
  });

  it('should mark the default preset with a badge', async () => {
    await renderPresets([createMockPreset('1', { isDefault: true })]);

    expect(screen.getByText('Default')).toBeInTheDocument();
  });

  it('should save a range preset changed to fixed', async () => {
    vi.mocked(pricePresets.update).mockResolvedValue({} as any);
    const user = await renderPresets([
      createMockPreset('1', { price: 0, minPrice: 3000, maxPrice: 10000 }),
    ]);

    await user.click(document.querySelector<HTMLElement>('button:has(.lucide-pencil)')!);
    await user.click(screen.getByRole('radio', { name: 'Fixed Price' }));
    await user.click(screen.getByRole('button', { name: 'Update Preset' }));

    await waitFor(() => expect(pricePresets.update).toHaveBeenCalled());
    const [, data] = vi.mocked(pricePresets.update).mock.calls[0];
    expect(JSON.parse(JSON.stringify(data))).toMatchObject({
      price: 5000,
      minPrice: null,
      maxPrice: null,
    });
  });

  it('should keep the typed price and format it on blur', async () => {
    const user = await renderPresets([]);
    await user.click(screen.getByRole('button', { name: 'Create Preset' }));
    const input = screen.getByLabelText('Price (USD)');

    await user.clear(input);
    await user.type(input, '25');
    expect(input).toHaveDisplayValue('25');
    await user.tab();

    // user-event keeps showing what was typed into a number input, so read the attribute
    expect(input).toHaveAttribute('value', '25.00');
  });

  it('should confirm before deleting a preset', async () => {
    vi.mocked(pricePresets.delete).mockResolvedValue({} as any);
    const user = await renderPresets([createMockPreset('1')]);

    await user.click(document.querySelector<HTMLElement>('button:has(.lucide-trash2)')!);
    expect(await screen.findByText('Delete Price Preset?')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(pricePresets.delete).toHaveBeenCalledWith('1'));
  });
});
