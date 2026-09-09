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

import { createHash } from 'node:crypto';

export const SUBSCRIPTION_MULTI_TIER_CAPABILITY = 'subscription_multi_tier_v1';
export const MAX_SUBSCRIPTION_TARGET_TIERS = 10;

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

function compareTierNames(left: string, right: string): number {
  const normalizedLeft = left.toLocaleLowerCase('en-US');
  const normalizedRight = right.toLocaleLowerCase('en-US');
  if (normalizedLeft < normalizedRight) return -1;
  if (normalizedLeft > normalizedRight) return 1;
  return left < right ? -1 : left > right ? 1 : 0;
}

export function canonicalizeSubscriptionTierNames(
  tierNames: readonly string[],
  primaryTierName?: string | null
): string[] {
  if (tierNames.length < 1 || tierNames.length > MAX_SUBSCRIPTION_TARGET_TIERS) {
    throw new Error(
      `Subscription target tiers must contain between 1 and ${MAX_SUBSCRIPTION_TARGET_TIERS} names`
    );
  }

  const canonical = tierNames.map((name) => {
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > 100 || CONTROL_CHARACTERS.test(trimmed)) {
      throw new Error('Subscription tier names must contain 1-100 printable characters');
    }
    return trimmed;
  });

  const normalized = canonical.map((name) => name.toLocaleLowerCase('en-US'));
  if (new Set(normalized).size !== normalized.length) {
    throw new Error('Subscription target tiers cannot contain duplicate names');
  }

  if (primaryTierName && !normalized.includes(primaryTierName.trim().toLocaleLowerCase('en-US'))) {
    throw new Error('Subscription target tiers must include the primary tier');
  }

  return canonical.sort(compareTierNames);
}

export function sameSubscriptionTierSet(
  left: readonly string[],
  right: readonly string[]
): boolean {
  try {
    const canonicalLeft = canonicalizeSubscriptionTierNames(left).map((name) =>
      name.toLocaleLowerCase('en-US')
    );
    const canonicalRight = canonicalizeSubscriptionTierNames(right).map((name) =>
      name.toLocaleLowerCase('en-US')
    );
    return (
      canonicalLeft.length === canonicalRight.length &&
      canonicalLeft.every((name, index) => name === canonicalRight[index])
    );
  } catch {
    return false;
  }
}

export function makeSubscriptionIdempotencyKey(input: {
  deviationId: string;
  targetTierId?: string | null;
  primaryTierName: string;
  targetTierNames: readonly string[];
  dryRun: boolean;
}): string {
  const canonicalNames = canonicalizeSubscriptionTierNames(
    input.targetTierNames,
    input.primaryTierName
  );

  // Preserve the original hash for singleton jobs so migrated queue history
  // remains idempotent across the compatibility release.
  if (
    canonicalNames.length === 1 &&
    canonicalNames[0].toLocaleLowerCase('en-US') ===
      input.primaryTierName.trim().toLocaleLowerCase('en-US')
  ) {
    return createHash('sha256')
      .update(
        `${input.deviationId}\0${input.targetTierId ?? ''}\0${input.primaryTierName.trim()}\0${input.dryRun ? 'dry' : 'live'}`
      )
      .digest('hex');
  }

  const normalizedNames = canonicalNames.map((name) => name.toLocaleLowerCase('en-US'));
  return createHash('sha256')
    .update(
      `v2\0${input.deviationId}\0${input.targetTierId ?? ''}\0${input.primaryTierName.trim().toLocaleLowerCase('en-US')}\0${JSON.stringify(normalizedNames)}\0${input.dryRun ? 'dry' : 'live'}`
    )
    .digest('hex');
}
