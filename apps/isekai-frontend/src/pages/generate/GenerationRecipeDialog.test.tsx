/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

import { describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { fireEvent, render, screen } from '@/test-helpers/test-utils';
import type { ComfyConnection } from '@/lib/api/generation';
import { GenerationRecipeDialog } from './GenerationRecipeDialog';

const connection: ComfyConnection = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Workstation',
  baseUrl: 'http://10.10.10.24:8188',
  enabled: true,
  lastOkAt: null,
  unreachableSince: null,
  lastError: null,
  createdAt: '2026-09-04T00:00:00.000Z',
  updatedAt: '2026-09-04T00:00:00.000Z',
};

describe('GenerationRecipeDialog', () => {
  it('preserves a new generator draft when polled connection data refreshes', async () => {
    const user = userEvent.setup();
    const props = {
      open: true,
      recipe: null,
      saving: false,
      onOpenChange: vi.fn(),
      onSave: vi.fn(),
    };
    const { rerender } = render(<GenerationRecipeDialog {...props} connections={[connection]} />);

    const name = screen.getByLabelText('Name');
    const description = screen.getByLabelText('Description');
    const workflow = screen.getByLabelText('Workflow JSON');
    await user.type(name, 'Daily portraits');
    await user.type(description, 'Keep my drafts stocked');
    fireEvent.change(workflow, { target: { value: '{"1":{"class_type":"IsekaiUpload"}}' } });

    rerender(
      <GenerationRecipeDialog
        {...props}
        connections={[{ ...connection, updatedAt: '2026-09-04T00:00:15.000Z' }]}
      />
    );

    expect(name).toHaveValue('Daily portraits');
    expect(description).toHaveValue('Keep my drafts stocked');
    expect(workflow).toHaveValue('{"1":{"class_type":"IsekaiUpload"}}');
  });
});
