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

import { useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import {
  SubscriptionTierTargets,
  buildSubscriptionTargetTierNames,
  subscriptionTierTargetError,
} from '@/components/SubscriptionTierTargets';

interface CreateAutomationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (data: {
    name: string;
    description?: string;
    color?: string;
    icon?: string;
    kind: 'publishing' | 'subscription';
    subscriptionTierName?: string;
    subscriptionTargetTierNames?: string[];
    subscriptionDryRun?: boolean;
  }) => Promise<void>;
}

export function CreateAutomationDialog({
  open,
  onOpenChange,
  onSubmit,
}: CreateAutomationDialogProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [loading, setLoading] = useState(false);
  const [kind, setKind] = useState<'publishing' | 'subscription'>('publishing');
  const [subscriptionTierName, setSubscriptionTierName] = useState('');
  const [additionalTierNames, setAdditionalTierNames] = useState<string[]>([]);
  const [subscriptionDryRun, setSubscriptionDryRun] = useState(true);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      !name.trim() ||
      (kind === 'subscription' &&
        subscriptionTierTargetError(subscriptionTierName, additionalTierNames))
    )
      return;

    setLoading(true);
    try {
      await onSubmit({
        name: name.trim(),
        description: description.trim() || undefined,
        kind,
        ...(kind === 'subscription'
          ? {
              subscriptionTierName: subscriptionTierName.trim(),
              subscriptionTargetTierNames: buildSubscriptionTargetTierNames(
                subscriptionTierName,
                additionalTierNames
              ),
              subscriptionDryRun,
            }
          : {}),
      });

      // Reset form
      setName('');
      setDescription('');
      setKind('publishing');
      setSubscriptionTierName('');
      setAdditionalTierNames([]);
      setSubscriptionDryRun(true);
      onOpenChange(false);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[500px]">
        <form onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle>Create New Workflow</DialogTitle>
            <DialogDescription>
              Schedule normal publishing or prepare Core drafts for a DeviantArt subscription tier.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label>Workflow type</Label>
              <Select
                value={kind}
                onValueChange={(value: 'publishing' | 'subscription') => setKind(value)}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="publishing">Publish drafts</SelectItem>
                  <SelectItem value="subscription">Drafts to subscription tier</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="name">
                Name <span className="text-destructive">*</span>
              </Label>
              <Input
                id="name"
                placeholder="e.g., Exclusive Posts, Free Artwork"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={100}
                required
              />
              <p className="text-xs text-muted-foreground">
                A descriptive name to identify this workflow
              </p>
            </div>

            {kind === 'subscription' && (
              <>
                <div className="space-y-2">
                  <Label htmlFor="subscription-tier-name">
                    Content tier <span className="text-destructive">*</span>
                  </Label>
                  <Input
                    id="subscription-tier-name"
                    placeholder="e.g., Tall"
                    value={subscriptionTierName}
                    onChange={(event) => setSubscriptionTierName(event.target.value)}
                    maxLength={100}
                    required
                  />
                  <p className="text-xs text-muted-foreground">
                    Primary content category; use the exact DeviantArt tier name.
                  </p>
                </div>
                <SubscriptionTierTargets
                  primaryTierName={subscriptionTierName}
                  additionalTierNames={additionalTierNames}
                  onChange={setAdditionalTierNames}
                  disabled={loading}
                />
                <div className="flex items-center justify-between rounded-lg border p-3">
                  <div>
                    <Label htmlFor="subscription-dry-run">Dry run</Label>
                    <p className="text-xs text-muted-foreground">
                      Upload drafts to Sta.sh, then stop before Save Changes so the browser mapping
                      can be verified.
                    </p>
                  </div>
                  <Switch
                    id="subscription-dry-run"
                    checked={subscriptionDryRun}
                    onCheckedChange={setSubscriptionDryRun}
                  />
                </div>
              </>
            )}

            <div className="space-y-2">
              <Label htmlFor="description">Description</Label>
              <Textarea
                id="description"
                placeholder="Optional description..."
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                maxLength={500}
                rows={3}
              />
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={
                !name.trim() ||
                loading ||
                (kind === 'subscription' && !subscriptionTierName.trim()) ||
                (kind === 'subscription' &&
                  Boolean(subscriptionTierTargetError(subscriptionTierName, additionalTierNames)))
              }
            >
              {loading ? 'Creating...' : 'Create Workflow'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
