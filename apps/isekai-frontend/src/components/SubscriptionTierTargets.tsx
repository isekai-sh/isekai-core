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

import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

interface SubscriptionTierTargetsProps {
  primaryTierName: string;
  additionalTierNames: string[];
  onChange: (tierNames: string[]) => void;
  disabled?: boolean;
}

export function buildSubscriptionTargetTierNames(
  primaryTierName: string,
  additionalTierNames: string[]
): string[] {
  return [primaryTierName, ...additionalTierNames].map((name) => name.trim()).filter(Boolean);
}

export function subscriptionTierTargetError(
  primaryTierName: string,
  additionalTierNames: string[]
): string | null {
  const targets = buildSubscriptionTargetTierNames(primaryTierName, additionalTierNames);
  if (!primaryTierName.trim()) return 'Enter the content tier first.';
  if (targets.length > 10) return 'DeviantArt supports at most 10 subscription tiers.';
  const normalized = targets.map((name) => name.toLocaleLowerCase('en-US'));
  if (new Set(normalized).size !== normalized.length) return 'Tier names must be unique.';
  return null;
}

export function SubscriptionTierTargets({
  primaryTierName,
  additionalTierNames,
  onChange,
  disabled = false,
}: SubscriptionTierTargetsProps) {
  const error = subscriptionTierTargetError(primaryTierName, additionalTierNames);

  return (
    <div className="space-y-2">
      <Label>Visible to tiers</Label>
      <div className="rounded-md border bg-muted/30 px-3 py-2 text-sm">
        {primaryTierName.trim() || 'Enter the content tier first'}
        {primaryTierName.trim() && (
          <span className="ml-2 text-xs text-muted-foreground">Primary · always included</span>
        )}
      </div>
      {additionalTierNames.map((name, index) => (
        <div className="flex gap-2" key={index}>
          <Input
            aria-label={`Additional visible tier ${index + 1}`}
            value={name}
            onChange={(event) => {
              const next = [...additionalTierNames];
              next[index] = event.target.value;
              onChange(next);
            }}
            placeholder="Additional exact tier name"
            maxLength={100}
            disabled={disabled}
          />
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={`Remove tier ${name || index + 1}`}
            onClick={() =>
              onChange(additionalTierNames.filter((_, itemIndex) => itemIndex !== index))
            }
            disabled={disabled}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => onChange([...additionalTierNames, ''])}
        disabled={disabled || additionalTierNames.length >= 9 || !primaryTierName.trim()}
      >
        <Plus className="mr-2 h-4 w-4" /> Add visible tier
      </Button>
      <p className={error ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
        {error ?? 'Core will require DeviantArt to select this exact audience set.'}
      </p>
    </div>
  );
}
