/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 */

import { describe, expect, it } from 'vitest';
import {
  canonicalizeSubscriptionTierNames,
  makeSubscriptionIdempotencyKey,
  sameSubscriptionTierSet,
} from './tiers.js';

describe('subscription tier sets', () => {
  it('trims, validates, and sorts an exact target set', () => {
    expect(canonicalizeSubscriptionTierNames([' Venti ', 'Tall', 'Grande'], 'Tall')).toEqual([
      'Grande',
      'Tall',
      'Venti',
    ]);
  });

  it('rejects case-insensitive duplicates and a missing primary tier', () => {
    expect(() => canonicalizeSubscriptionTierNames(['Tall', 'tall'], 'Tall')).toThrow('duplicate');
    expect(() => canonicalizeSubscriptionTierNames(['Grande', 'Venti'], 'Tall')).toThrow(
      'primary tier'
    );
  });

  it('compares target sets without depending on input order or case', () => {
    expect(sameSubscriptionTierSet(['Tall', 'Grande'], ['grande', 'tall'])).toBe(true);
    expect(sameSubscriptionTierSet(['Tall'], ['Tall', 'Grande'])).toBe(false);
  });

  it('preserves the legacy singleton idempotency hash', () => {
    const legacy = makeSubscriptionIdempotencyKey({
      deviationId: 'deviation-1',
      targetTierId: null,
      primaryTierName: 'Tall',
      targetTierNames: ['Tall'],
      dryRun: false,
    });
    const reordered = makeSubscriptionIdempotencyKey({
      deviationId: 'deviation-1',
      targetTierId: null,
      primaryTierName: 'Tall',
      targetTierNames: ['Venti', 'Tall', 'Grande'],
      dryRun: false,
    });
    const canonical = makeSubscriptionIdempotencyKey({
      deviationId: 'deviation-1',
      targetTierId: null,
      primaryTierName: 'Tall',
      targetTierNames: ['Grande', 'Tall', 'Venti'],
      dryRun: false,
    });

    expect(legacy).toBe('eb82383ed9ffaf8d8e451b1ddf74332db0df4e7330601efac99c51520a98f6d7');
    expect(reordered).toBe(canonical);
  });
});
